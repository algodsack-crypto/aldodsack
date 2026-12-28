"""Teste Win32 do executável sem instalador no runner Windows descartável."""

import ctypes
import subprocess
import time
from contextlib import contextmanager
from ctypes import wintypes as win
from pathlib import Path

EXE = Path(__file__).resolve().parents[1] / "src-tauri/target/release/aldodsack.exe"
TITLE = "Gerenciador E-commerce"
WM_CLOSE = 0x0010
WM_COMMAND = 0x0111
WM_SYSCOMMAND = 0x0112
SC_CLOSE = 0xF060
# muda 0.22 atribui IDs Win32 a partir de 1000, na ordem de criação em tray.rs.
# Revisar ao mudar a dependência ou os primeiros itens de menu do aplicativo.
OPEN = 1000
QUIT = 1001

user32 = ctypes.WinDLL("user32", use_last_error=True)
user32.FindWindowExW.argtypes = [win.HWND, win.HWND, win.LPCWSTR, win.LPCWSTR]
user32.FindWindowExW.restype = win.HWND
user32.GetWindowThreadProcessId.argtypes = [win.HWND, ctypes.POINTER(win.DWORD)]
user32.IsWindowVisible.argtypes = [win.HWND]
user32.IsIconic.argtypes = [win.HWND]
user32.PostMessageW.argtypes = [win.HWND, win.UINT, win.WPARAM, win.LPARAM]
user32.SendMessageTimeoutW.argtypes = [
    win.HWND, win.UINT, win.WPARAM, win.LPARAM, win.UINT, win.UINT, ctypes.POINTER(ctypes.c_size_t)
]


@contextmanager
def launch():
    process = subprocess.Popen([str(EXE)])
    try:
        yield process
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)


def owner(hwnd):
    pid = win.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return pid.value


def find_window(pid, *, title=None, class_name=None):
    hwnd = None
    while hwnd := user32.FindWindowExW(None, hwnd, class_name, title):
        if owner(hwnd) == pid:
            return hwnd


def post(app, hwnd, message, command):
    if app.poll() is not None or owner(hwnd) != app.pid:
        raise RuntimeError("A janela de destino não pertence mais ao processo original")
    if message == WM_SYSCOMMAND:
        # Windows sends SC_CLOSE synchronously. The keyboard form has lParam = -1.
        result = ctypes.c_size_t()
        if not user32.SendMessageTimeoutW(hwnd, message, command, -1, 0, 15000, ctypes.byref(result)):
            raise ctypes.WinError(ctypes.get_last_error())
    elif not user32.PostMessageW(hwnd, message, command, 0):
        raise ctypes.WinError(ctypes.get_last_error())


def wait_for(process, condition, description, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Processo original saiu ({process.returncode}) ao {description}")
        if result := condition():
            return result
        time.sleep(0.1)
    raise TimeoutError(f"Tempo esgotado ao {description}")


def smoke():
    started = time.monotonic()
    with launch() as app:
        def visible_main():
            hwnd = find_window(app.pid, title=TITLE)
            if hwnd and user32.IsWindowVisible(hwnd) and not user32.IsIconic(hwnd):
                return hwnd

        # The disposable runner also has to initialize a fresh WebView2 profile.
        main = wait_for(app, visible_main, "abrir a janela principal", timeout=85)
        wait_for(app, lambda: find_window(app.pid, class_name="tray_icon_app"), "iniciar a bandeja")
        print(f"Janela e bandeja prontas em {time.monotonic() - started:.1f}s", flush=True)

        def close_to_tray(message, command):
            print(f"Fechando janela via {message:#x}", flush=True)
            post(app, main, message, command)
            wait_for(app, lambda: not user32.IsWindowVisible(main), "ocultar a janela")
            # A destruição da janela também pode começar por ocultá-la.
            time.sleep(1)
            if app.poll() is not None or owner(main) != app.pid or user32.IsWindowVisible(main):
                raise RuntimeError("O aplicativo não permaneceu em segundo plano")
            # tray-icon 0.27 cria esta janela mesmo sem Explorer. Cliques exigem a bandeja real.
            tray = find_window(app.pid, class_name="tray_icon_app")
            if not tray:
                raise RuntimeError("Janela de eventos da bandeja ausente")
            return tray

        close_to_tray(WM_CLOSE, 0)
        with launch() as second:
            if second.wait(timeout=15) != 0:
                raise RuntimeError(f"Segunda instância saiu com erro {second.returncode}")
        wait_for(app, lambda: visible_main() == main, "restaurar a janela pelo executável")

        tray = close_to_tray(WM_SYSCOMMAND, SC_CLOSE)
        post(app, tray, WM_COMMAND, OPEN)
        wait_for(app, lambda: visible_main() == main, "restaurar a janela pelo menu")
        post(app, tray, WM_COMMAND, QUIT)
        if app.wait(timeout=10) != 0:
            raise RuntimeError(f"Encerrar Gerenciador saiu com erro {app.returncode}")
        print("WM_CLOSE, instância única, SC_CLOSE, Abrir e Encerrar passaram.")


if __name__ == "__main__":
    smoke()

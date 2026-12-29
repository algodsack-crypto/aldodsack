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
# Os dois cenários dividem os 2 minutos do CI, com margem para encerrar os processos.
DEADLINE = time.monotonic() + 108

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
def launch(*args):
    process = subprocess.Popen([str(EXE), *args])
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


def visible_main(app):
    hwnd = find_window(app.pid, title=TITLE)
    if hwnd and user32.IsWindowVisible(hwnd) and not user32.IsIconic(hwnd):
        return hwnd


def remaining(timeout):
    seconds = DEADLINE - time.monotonic()
    if seconds <= 0:
        raise TimeoutError("Tempo total do teste Win32 esgotado")
    return min(timeout, seconds)


def post(app, hwnd, message, command):
    if app.poll() is not None or owner(hwnd) != app.pid:
        raise RuntimeError("A janela de destino não pertence mais ao processo original")
    if message == WM_SYSCOMMAND:
        # Windows sends SC_CLOSE synchronously. The keyboard form has lParam = -1.
        result = ctypes.c_size_t()
        timeout_ms = int(remaining(15) * 1000)
        if not user32.SendMessageTimeoutW(hwnd, message, command, -1, 0, timeout_ms, ctypes.byref(result)):
            raise ctypes.WinError(ctypes.get_last_error())
    elif not user32.PostMessageW(hwnd, message, command, 0):
        raise ctypes.WinError(ctypes.get_last_error())


def wait_for(process, condition, description, timeout=10):
    deadline = time.monotonic() + remaining(timeout)
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Processo original saiu ({process.returncode}) ao {description}")
        if result := condition():
            return result
        time.sleep(0.1)
    raise TimeoutError(f"Tempo esgotado ao {description}")


def open_and_quit(app, main, tray):
    post(app, tray, WM_COMMAND, OPEN)
    wait_for(app, lambda: visible_main(app) == main, "restaurar a janela pelo menu")
    post(app, tray, WM_COMMAND, QUIT)
    if app.wait(timeout=remaining(10)) != 0:
        raise RuntimeError(f"Encerrar Gerenciador saiu com erro {app.returncode}")


def smoke_background():
    started = time.monotonic()
    with launch("--background") as app:
        def hidden_windows():
            hwnd = find_window(app.pid, title=TITLE)
            if hwnd and user32.IsWindowVisible(hwnd):
                raise RuntimeError("--background exibiu a janela principal")
            tray = find_window(app.pid, class_name="tray_icon_app")
            if hwnd and tray:
                return hwnd, tray

        # The disposable runner also has to initialize a fresh WebView2 profile.
        main, tray = wait_for(app, hidden_windows, "iniciar em segundo plano", timeout=85)
        print(f"Bandeja pronta com janela oculta em {time.monotonic() - started:.1f}s", flush=True)

        # A inicialização e a segunda instância podem agendar a exibição da janela.
        def stay_hidden(second=None):
            until = time.monotonic() + 1

            def checked():
                if hidden_windows() != (main, tray):
                    raise RuntimeError("--background perdeu a janela ou a bandeja original")
                if second is not None:
                    return second.poll() is not None
                return time.monotonic() >= until

            wait_for(app, checked, "permanecer oculto com --background", timeout=15)

        stay_hidden()
        with launch("--background") as second:
            stay_hidden(second)
            if second.returncode != 0:
                raise RuntimeError(f"Segunda instância saiu com erro {second.returncode}")
        stay_hidden()
        open_and_quit(app, main, tray)
        print("--background inicial e repetido, Abrir e Encerrar passaram.", flush=True)


def smoke():
    started = time.monotonic()
    with launch() as app:
        main = wait_for(app, lambda: visible_main(app), "abrir a janela principal", timeout=85)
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
            if second.wait(timeout=remaining(15)) != 0:
                raise RuntimeError(f"Segunda instância saiu com erro {second.returncode}")
        wait_for(app, lambda: visible_main(app) == main, "restaurar a janela pelo executável")

        tray = close_to_tray(WM_SYSCOMMAND, SC_CLOSE)
        open_and_quit(app, main, tray)
        print("WM_CLOSE, instância única, SC_CLOSE, Abrir e Encerrar passaram.")


if __name__ == "__main__":
    smoke_background()
    smoke()

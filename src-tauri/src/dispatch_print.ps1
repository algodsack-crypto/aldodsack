$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$printPages = [Collections.Generic.List[byte[]]]::new()
$pageIndex = $totalPixels = $totalBytes = 0

# Keep only encoded PNGs between preflight and printing. GDI+ needs the stream while drawing.
function Use-PrintPage([byte[]] $bytes, $argsPage) {
    $stream = [IO.MemoryStream]::new($bytes, $false)
    $image = $null
    try {
        $image = [Drawing.Image]::FromStream($stream, $false, $true)
        $pixels = [long]$image.Width * $image.Height
        if ($image.Width -gt 8192 -or $image.Height -gt 8192 -or $pixels -gt 5000000) { throw 'size' }
        if (!$argsPage) { return $pixels }

        # With OriginAtMargins off, GDI already starts at the printable area's origin.
        $area = $argsPage.PageSettings.PrintableArea
        $scale = [Math]::Min($area.Width / $image.Width, $area.Height / $image.Height)
        $width = $image.Width * $scale
        $height = $image.Height * $scale
        $bounds = [Drawing.RectangleF]::new(($area.Width - $width) / 2, ($area.Height - $height) / 2, $width, $height)
        $argsPage.Graphics.DrawImage($image, $bounds)
    } finally {
        if ($image) { $image.Dispose() }
        $stream.Dispose()
    }
}

function Add-PrintPage([byte[]] $bytes, $location) {
    $script:failure = "Não foi possível abrir a imagem da $location."
    $pixels = Use-PrintPage $bytes
    if ($totalPixels + $pixels -gt 100000000 -or $totalBytes + $bytes.Length -gt 96MB) {
        $script:failure = 'O lote excede 100 megapixels ou 96 MiB de imagens. Divida o lote.'
        throw 'batch'
    }
    $script:totalPixels += $pixels
    $script:totalBytes += $bytes.Length
    $printPages.Add($bytes)
}

function Convert-PdfPage($pdf, $index, $asAction, $location, [switch] $sheet) {
    $page = $target = $null
    try {
        $script:failure = "Não foi possível ler as dimensões da $location."
        $page = $pdf.GetPage($index)
        # WinRT uses 96 dpi units. Allow 1 mm for rounding PDF page dimensions.
        if ($sheet) {
            $w = [double]$page.Size.Width * 25.4 / 96
            $h = [double]$page.Size.Height * 25.4 / 96
            if ([Math]::Abs([Math]::Min($w, $h) - 210) -gt 1 -or
                [Math]::Abs([Math]::Max($w, $h) - 297) -gt 1) {
                $script:failure = "A $location deve ter tamanho A4."
                throw 'A4'
            }
        }
        # Keep the 203 dpi preview resolution for printing too.
        $width = [Math]::Round([double]$page.Size.Width * 203 / 96)
        $height = [Math]::Round([double]$page.Size.Height * 203 / 96)
        if (!($width -ge 1 -and $height -ge 1) -or [double]::IsInfinity($width * $height)) { throw 'size' }
        $scale = [Math]::Min(8192 / [Math]::Max($width, $height), [Math]::Sqrt(5000000 / ($width * $height)))
        if ($scale -lt 1) {
            $width = [Math]::Max(1.0, [Math]::Floor($width * $scale))
            $height = [Math]::Max(1.0, [Math]::Floor($height * $scale))
        }
        $script:failure = "Não foi possível renderizar a $location em PNG."
        $options = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType=WindowsRuntime]::new()
        $options.DestinationWidth = $width
        $options.DestinationHeight = $height
        $options.BitmapEncoderId = [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]::PngEncoderId
        $options.IsIgnoringHighContrast = $true
        $stream = [IO.MemoryStream]::new()
        $target = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($stream)
        $render = $page.RenderToStreamAsync($target, $options)
        $renderTask = $asAction.Invoke($null, @($render))
        [void]$renderTask.GetAwaiter().GetResult()
        return ,$stream.ToArray()
    } finally {
        if ($page) { $page.Dispose() }
        if ($target) { $target.Dispose() }
    }
}

function Convert-Pdf([byte[]] $bytes, $number = 1, [switch] $sheet) {
    $script:failure = 'Não foi possível iniciar o renderizador de PDF do Windows.'
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $pdfType = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType=WindowsRuntime]
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    }
    # PowerShell 5.1 cannot resolve AsTask on the WinRT COM proxy directly.
    $asAction = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
    }
    $script:failure = "Não foi possível abrir o PDF $number. Use um PDF válido sem senha."
    $source = $null
    try {
        $source = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream([IO.MemoryStream]::new($bytes, $false))
        $operation = $pdfType::LoadFromStreamAsync($source)
        $task = $asTask.MakeGenericMethod($pdfType).Invoke($null, @($operation))
        $pdf = $task.GetAwaiter().GetResult()
        if ($sheet -and $pdf.PageCount -ne 1) {
            $script:failure = "O PDF $number deve conter uma única página A4."
            throw 'pages'
        }
        if ($pdf.PageCount -lt 1) { throw 'empty' }
        $png = Convert-PdfPage $pdf 0 $asAction "página 1 do PDF $number" -sheet:$sheet
        return ,$png
    } finally {
        if ($source) { $source.Dispose() }
    }
}

function Add-PrintBatch($pages, $kind = 'sheet') {
    $number = 0
    foreach ($encoded in $pages) {
        $number++
        $script:failure = "Não foi possível decodificar o arquivo $number."
        $bytes = [Convert]::FromBase64String($encoded)
        if ($kind -eq 'sheet_pdf') {
            $bytes = Convert-Pdf $bytes $number -sheet
        }
        Add-PrintPage $bytes "página do arquivo $number"
    }
}

function Write-Page($sender, $argsPage) {
    try {
        Use-PrintPage $printPages[$script:pageIndex] $argsPage
    } catch {
        $script:failure = "Falha ao desenhar a página $($script:pageIndex + 1) do lote. Confira a fila antes de repetir."
        throw
    }
    $script:pageIndex++
    $argsPage.HasMorePages = $script:pageIndex -lt $printPages.Count
}

$document = $null
$failure = 'Não foi possível preparar os dados de impressão.'
try {
    Add-Type -AssemblyName System.Web.Extensions
    $serializer = [Web.Script.Serialization.JavaScriptSerializer]::new()
    $serializer.MaxJsonLength = 50MB
    $request = $serializer.DeserializeObject([Console]::In.ReadToEnd())
    if ($request.mode -eq 'preview') {
        $failure = 'Não foi possível decodificar o PDF da prévia.'
        $bytes = [Convert]::FromBase64String($request.page)
        $png = Convert-Pdf $bytes
        $failure = 'Não foi possível codificar a prévia em PNG.'
        [Console]::WriteLine([Convert]::ToBase64String($png))
        return
    }
    if ($request.mode -ne 'print') { throw 'mode' }

    $zebra = '(?<![a-z0-9])ZD[ _-]*220[dt]?(?![a-z0-9])'
    $brother = '(?<![a-z0-9])DCP[ _-]*T530DW(?![a-z0-9])'
    switch ($request.kind) {
        'label' { $model = 'Zebra ZD220'; $pattern = $zebra; $other = $brother }
        { $_ -in 'sheet', 'sheet_pdf' } { $model = 'Brother DCP-T530DW'; $pattern = $brother; $other = $zebra }
        default { throw 'kind' }
    }

    $failure = "Não foi possível consultar a fila da $model no Windows."
    $queues = @(Get-CimInstance -ClassName Win32_Printer | Where-Object {
        $_.Name -match $pattern -or $_.DriverName -match $pattern
    })
    if (!$queues.Count) {
        $failure = "Impressora $model não encontrada no Windows."
        throw 'queue'
    }
    if ($queues.Count -ne 1) {
        $failure = "Mais de uma fila encontrada para $model. Mantenha uma única fila para esse modelo."
        throw 'queue'
    }
    $queue = $queues[0]
    if ($queue.Name -match $other -or $queue.DriverName -match $other) {
        $failure = "Identificação ambígua da $model. Confira o nome da fila e o driver."
        throw 'queue'
    }
    $failure = "A fila da $model está indisponível. Confira a conexão e o driver."
    if (!$queue.Name -or !$queue.PortName -or $queue.WorkOffline -or $queue.PrinterStatus -in 6,7 -or
        $queue.PortName -match '^(FILE|PORTPROMPT|NUL):?$') { throw 'queue' }
    if ($request.kind -eq 'label') {
        $failure = 'Confira o driver ZPL da Zebra ZD220 no Windows.'
        if ($queue.DriverName -notmatch $zebra -or $queue.DriverName -notmatch '\b(ZDesigner|Zebra)\b' -or
            $queue.DriverName -match '(?<![a-z0-9])EPL2?(?![a-z0-9])' -or $request.pages.Count) { throw 'driver' }
        [Console]::WriteLine('QUEUE ' + $queue.Name)
        return
    }

    Add-Type -AssemblyName System.Drawing
    $document = [Drawing.Printing.PrintDocument]::new()
    $settings = $document.PrinterSettings
    $settings.PrinterName = $queue.Name
    if (!$settings.IsValid) { throw 'queue' }
    $settings.PrintToFile = $false
    $settings.Copies = 1
    if ($settings.CanDuplex) { $settings.Duplex = [Drawing.Printing.Duplex]::Simplex }
    $document.PrintController = [Drawing.Printing.StandardPrintController]::new()
    $document.OriginAtMargins = $false
    $document.DocumentName = 'Expedição - ' + $model
    $failure = 'O driver da Brother DCP-T530DW precisa oferecer papel A4.'
    $paper = $settings.PaperSizes | Where-Object { $_.Kind -eq 'A4' } | Select-Object -First 1
    if (!$paper) { throw 'A4' }
    $document.DefaultPageSettings.PaperSize = $paper
    $document.DefaultPageSettings.Landscape = $false
    if ($request.kind -eq 'sheet_pdf') { $document.DefaultPageSettings.Color = $false }
    $failure = "Área imprimível inválida na $model. Confira o papel configurado no driver."
    $area = $document.DefaultPageSettings.PrintableArea
    if ($area.Width -le 0 -or $area.Height -le 0) { throw 'paper' }

    # Decode the entire batch before opening a job.
    Add-PrintBatch $request.pages $request.kind
    if ($printPages.Count) {
        $failure = "Falha no envio à $model. Confira a fila antes de repetir o lote."
        $document.add_PrintPage(${function:Write-Page})
        $document.Print()
        if ($script:pageIndex -ne $printPages.Count) {
            $failure = "Envio incompleto à $model. Confira a fila antes de repetir o lote."
            throw 'print'
        }
    }
    [Console]::WriteLine('OK')
} catch {
    [Console]::WriteLine('ERRO ' + $failure)
    exit 1
} finally {
    if ($document) { $document.Dispose() }
}

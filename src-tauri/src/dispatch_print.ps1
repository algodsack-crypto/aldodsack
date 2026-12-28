$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Convert-PdfPage([byte[]] $bytes) {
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
    $source = $target = $page = $null
    try {
        $source = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream([IO.MemoryStream]::new($bytes, $false))
        $operation = $pdfType::LoadFromStreamAsync($source)
        $task = $asTask.MakeGenericMethod($pdfType).Invoke($null, @($operation))
        $pdf = $task.GetAwaiter().GetResult()
        if ($pdf.PageCount -ne 1) { throw 'PDF' }
        $page = $pdf.GetPage(0)

        # WinRT measures the page in 96 dpi units. The ZD220 prints at 203 dpi.
        $width = [Math]::Round($page.Size.Width * 203 / 96)
        $height = [Math]::Round($page.Size.Height * 203 / 96)
        if ($width -lt 1 -or $height -lt 1 -or $width -gt 8192 -or $height -gt 8192 -or
            $width * $height -gt 5000000) { throw 'PDF' }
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
        if ($source) { $source.Dispose() }
    }
}

function Write-Page($sender, $argsPage) {
    $image = $images[$script:pageIndex]
    # With OriginAtMargins off, GDI already starts at the printable area's origin.
    $area = $argsPage.PageSettings.PrintableArea
    $scale = [Math]::Min($area.Width / $image.Width, $area.Height / $image.Height)
    $width = $image.Width * $scale
    $height = $image.Height * $scale
    $bounds = [Drawing.RectangleF]::new(($area.Width - $width) / 2, ($area.Height - $height) / 2, $width, $height)
    $argsPage.Graphics.DrawImage($image, $bounds)
    $script:pageIndex++
    $argsPage.HasMorePages = $script:pageIndex -lt $images.Count
}

$document = $null
$images = [Collections.Generic.List[object]]::new()
$streams = [Collections.Generic.List[object]]::new()
$failure = 'Não foi possível preparar os dados de impressão.'
try {
    Add-Type -AssemblyName System.Web.Extensions
    $serializer = [Web.Script.Serialization.JavaScriptSerializer]::new()
    $serializer.MaxJsonLength = 50MB
    $request = $serializer.DeserializeObject([Console]::In.ReadToEnd())
    if ($request.mode -eq 'preview') {
        $failure = 'Não foi possível gerar a prévia da etiqueta. Use PDF de uma página sem senha.'
        $bytes = [Convert]::FromBase64String($request.page)
        $png = Convert-PdfPage $bytes
        [Console]::WriteLine([Convert]::ToBase64String($png))
        return
    }
    if ($request.mode -ne 'print') { throw 'mode' }

    $zebra = '(?<![a-z0-9])ZD[ _-]*220[dt]?(?![a-z0-9])'
    $brother = '(?<![a-z0-9])DCP[ _-]*T530DW(?![a-z0-9])'
    switch ($request.kind) {
        'label' { $model = 'Zebra ZD220'; $pattern = $zebra; $other = $brother }
        'sheet' { $model = 'Brother DCP-T530DW'; $pattern = $brother; $other = $zebra }
        default { throw 'kind' }
    }

    $failure = "Não foi possível consultar a fila da $model no Windows."
    Add-Type -AssemblyName System.Drawing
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
    if (!$queue.Name -or $queue.WorkOffline -or $queue.PrinterStatus -eq 7 -or
        $queue.PortName -match '^(FILE|PORTPROMPT|NUL):?$') { throw 'queue' }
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
    if ($request.kind -eq 'sheet') {
        $failure = 'O driver da Brother DCP-T530DW precisa oferecer papel A4.'
        $paper = $settings.PaperSizes | Where-Object { $_.Kind -eq 'A4' } | Select-Object -First 1
        if (!$paper) { throw 'A4' }
        $document.DefaultPageSettings.PaperSize = $paper
        $document.DefaultPageSettings.Landscape = $false
    }
    $failure = "Área imprimível inválida na $model. Confira o papel configurado no driver."
    $area = $document.DefaultPageSettings.PrintableArea
    if ($area.Width -le 0 -or $area.Height -le 0) { throw 'paper' }

    # Decode the entire batch before opening a job. GDI+ needs the streams kept alive.
    foreach ($encoded in $request.pages) {
        $number = $images.Count + 1
        $failure = "Não foi possível abrir a página $number. Use PNG válido ou PDF de uma página sem senha."
        $bytes = [Convert]::FromBase64String($encoded)
        if ($bytes[0] -eq 0x25) { $bytes = Convert-PdfPage $bytes }
        $stream = [IO.MemoryStream]::new($bytes, $false)
        $streams.Add($stream)
        $images.Add([Drawing.Image]::FromStream($stream, $false, $true))
    }
    if ($images.Count) {
        $failure = "Falha no envio à $model. Confira a fila antes de repetir o lote."
        $script:pageIndex = 0
        $document.add_PrintPage(${function:Write-Page})
        $document.Print()
        if ($script:pageIndex -ne $images.Count) { throw 'print' }
    }
    [Console]::WriteLine('OK')
} catch {
    [Console]::WriteLine('ERRO ' + $failure)
    exit 1
} finally {
    if ($document) { $document.Dispose() }
    foreach ($image in $images) { $image.Dispose() }
    foreach ($stream in $streams) { $stream.Dispose() }
}

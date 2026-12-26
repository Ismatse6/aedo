# Instala el servidor de voz de Aedo en Windows. No necesita permisos de administrador.
#   irm https://aedo.fyi/install.ps1 | iex
# Todo va dentro de una funcion para que una descarga cortada no ejecute medio programa.
function Install-Aedo {
    # Con 'Stop', PowerShell 5 se detiene en cuanto un programa escribe un aviso.
    $ErrorActionPreference = 'Continue'
    $ProgressPreference = 'SilentlyContinue'
    $site = if ($env:AEDO_SITE) { $env:AEDO_SITE } else { 'https://aedo.fyi' }
    $es = if ($env:AEDO_LANG) { $env:AEDO_LANG -like 'es*' } else { (Get-Culture).TwoLetterISOLanguageName -eq 'es' }
    function Say($a, $b) { if ($es) { Write-Host "  $a" } else { Write-Host "  $b" } }

    # Windows PowerShell 5 puede empezar con un cifrado que los servidores actuales ya no aceptan.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $bin = Join-Path $HOME '.local\bin'
    $env:Path = "$bin;$env:Path"
    if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
        Say 'Descargando uv, que se ocupa de Python...' 'Downloading uv, which takes care of Python...'
        # En otro proceso: su instalador puede terminar con 'exit' y cerraria esta ventana.
        powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/0.14.0/install.ps1 | iex" | Out-Null
        if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
            Say 'No se ha podido instalar uv. Mira https://docs.astral.sh/uv/' 'uv could not be installed. See https://docs.astral.sh/uv/'
            return
        }
    }

    # Windows no deja cambiar un programa que esta en marcha.
    $old = Get-Command aedo-server -ErrorAction SilentlyContinue
    if ($old) { & $old.Source service stop 2>$null | Out-Null }

    try { $wheel = "$(Invoke-RestMethod "$site/dl/latest.txt" -ErrorAction Stop)".Trim() }
    catch {
        Say "No se ha podido conectar con $site" "Could not connect to $site"
        return
    }
    Say 'Instalando el servidor de Aedo...' 'Installing the Aedo server...'
    uv tool install --quiet --force --reinstall-package aedo-server --refresh-package aedo-server --python 3.12 "$site/dl/$wheel"
    if ($LASTEXITCODE -ne 0) {
        Say 'La instalacion ha fallado.' 'The installation failed.'
        return
    }
    uv tool update-shell 2>$null | Out-Null

    # AEDO_YES=1 instala sin preguntar.
    $options = @('setup')
    if ($env:AEDO_YES) { $options += '--yes' }
    if ($env:AEDO_ENGINE) { $options += @('--engine', $env:AEDO_ENGINE) }
    & (Join-Path (uv tool dir --bin) 'aedo-server.exe') @options
}

Install-Aedo

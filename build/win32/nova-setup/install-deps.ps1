#---------------------------------------------------------------------------------------------
#  Nova IDE
#  Dependency assistant. Reads requirements.txt (next to this script), shows what is missing
#  on this PC and asks before installing: required items with winget, the optional agent
#  CLIs with "npm install -g". The installer checks the required items on its own wizard page
#  (code.iss) and no longer opens this script; it runs from the Start menu ("Nova IDE - Install
#  Dependencies").
#---------------------------------------------------------------------------------------------

param(
	[string]$Requirements = (Join-Path $PSScriptRoot 'requirements.txt'),
	[ValidateSet('pt-br', 'en')]
	[string]$Lang = 'pt-br'
)

$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
$Host.UI.RawUI.WindowTitle = 'Nova IDE'

$texts = @{
	'pt-br' = @{
		Title = 'Nova IDE - Assistente de dependências'
		NoFile = 'Arquivo de requisitos não encontrado: {0}'
		Required = 'Obrigatórios (a IDE precisa)'
		Optional = 'Opcionais (CLIs dos agentes de IA)'
		Installed = 'instalado'
		Missing = 'falta'
		AllRequiredOk = 'Todos os obrigatórios já estão instalados.'
		AskRequired = 'Instalar agora o que falta dos obrigatórios? [S/n]'
		AskOptional = 'Quais CLIs instalar? Números separados por vírgula, T = todas as que faltam, Enter = nenhuma'
		AllOptionalOk = 'Todas as CLIs opcionais já estão instaladas.'
		Installing = 'Instalando {0}...'
		Done = '{0}: pronto.'
		Failed = '{0}: falhou (código {1}). Instale manualmente: {2}'
		NoWinget = 'O winget não está disponível. Instale o "App Installer" pela Microsoft Store ou baixe {0} em {1}'
		NoNpm = 'O npm não foi encontrado (vem com o Node.js). Instale o Node.js primeiro e rode este assistente de novo.'
		LoginTitle = 'Próximos passos (login de cada CLI, uma vez só, num terminal):'
		Restart = 'Feche e abra a Nova IDE para ela enxergar os programas novos no PATH.'
		Again = 'Para rodar este assistente de novo: menu Iniciar > "Nova IDE - Instalar Dependências".'
		PressEnter = 'Pressione Enter para fechar'
		Yes = '^(s|sim|y|yes)?$'
		All = '^(t|todas|a|all)$'
	}
	'en' = @{
		Title = 'Nova IDE - Dependency assistant'
		NoFile = 'Requirements file not found: {0}'
		Required = 'Required (the IDE needs them)'
		Optional = 'Optional (AI agent CLIs)'
		Installed = 'installed'
		Missing = 'missing'
		AllRequiredOk = 'All required items are already installed.'
		AskRequired = 'Install the missing required items now? [Y/n]'
		AskOptional = 'Which CLIs should be installed? Comma-separated numbers, A = all missing ones, Enter = none'
		AllOptionalOk = 'All optional CLIs are already installed.'
		Installing = 'Installing {0}...'
		Done = '{0}: done.'
		Failed = '{0}: failed (code {1}). Install it manually: {2}'
		NoWinget = 'winget is not available. Install "App Installer" from the Microsoft Store or download {0} from {1}'
		NoNpm = 'npm was not found (it ships with Node.js). Install Node.js first and run this assistant again.'
		LoginTitle = 'Next steps (sign in to each CLI once, in a terminal):'
		Restart = 'Close and reopen Nova IDE so it sees the new programs on the PATH.'
		Again = 'To run this assistant again: Start menu > "Nova IDE - Install Dependencies".'
		PressEnter = 'Press Enter to close'
		Yes = '^(y|yes|s|sim)?$'
		All = '^(a|all|t|todas)$'
	}
}
$t = $texts[$Lang]

$downloadPages = @{
	'OpenJS.NodeJS.LTS' = 'https://nodejs.org/'
	'Git.Git' = 'https://git-scm.com/download/win'
	'Gyan.FFmpeg.Essentials' = 'https://www.gyan.dev/ffmpeg/builds/'
}
$loginHints = @{
	'claude' = 'claude  ->  /login'
	'codex' = 'codex login'
	'agy' = 'agy acp --login'
	'opencode' = 'opencode auth login'
	'grok' = 'grok login'
}

function Update-SessionPath {
	# winget and npm change the PATH in the registry; reload it so the next checks see the new programs.
	# The winget links and the folders of the Antigravity CLI installer (agy) may not be on it yet.
	$machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
	$user = [Environment]::GetEnvironmentVariable('Path', 'User')
	$npmBin = Join-Path $env:APPDATA 'npm'
	$wingetLinks = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'
	$agyBin = Join-Path $env:LOCALAPPDATA 'agy\bin'
	$agyOldBin = Join-Path $env:USERPROFILE '.gemini\bin'
	$env:Path = (@($machine, $user, $npmBin, $wingetLinks, $agyBin, $agyOldBin) | Where-Object { $_ }) -join ';'
}

function Test-Installed([string]$command) {
	return [bool](Get-Command $command -ErrorAction SilentlyContinue)
}

function Read-Requirements([string]$path) {
	$items = @()
	foreach ($line in Get-Content -LiteralPath $path -Encoding UTF8) {
		$trimmed = $line.Trim()
		if (-not $trimmed -or $trimmed.StartsWith('#')) {
			continue
		}
		$fields = $trimmed.Split('|') | ForEach-Object { $_.Trim() }
		if ($fields.Count -lt 5) {
			continue
		}
		$items += [pscustomobject]@{
			Category = $fields[0]
			Name = $fields[1]
			Command = $fields[2]
			Installer = $fields[3]
			Package = $fields[4]
			Purpose = if ($fields.Count -gt 5) { $fields[5] } else { '' }
		}
	}
	return $items
}

function Install-Item($item) {
	Write-Host ''
	Write-Host ($t.Installing -f $item.Name) -ForegroundColor Cyan
	if ($item.Installer -eq 'winget') {
		if (-not (Test-Installed 'winget')) {
			Write-Host ($t.NoWinget -f $item.Name, $downloadPages[$item.Package]) -ForegroundColor Yellow
			if ($downloadPages[$item.Package]) {
				Start-Process $downloadPages[$item.Package]
			}
			return
		}
		& winget install --id $item.Package --exact --source winget --accept-package-agreements --accept-source-agreements
	} elseif ($item.Installer -eq 'npm') {
		if (-not (Test-Installed 'npm')) {
			Write-Host $t.NoNpm -ForegroundColor Yellow
			return
		}
		& npm install -g $item.Package
	} elseif ($item.Installer -eq 'script') {
		# Official install script of a CLI that has no winget nor npm package (Antigravity CLI).
		& powershell -NoProfile -ExecutionPolicy Bypass -Command "irm $($item.Package) | iex"
	} else {
		return
	}
	$code = $LASTEXITCODE
	Update-SessionPath
	if (Test-Installed $item.Command) {
		Write-Host ($t.Done -f $item.Name) -ForegroundColor Green
	} else {
		$manual = if ($item.Installer -eq 'npm') { "npm install -g $($item.Package)" } elseif ($item.Installer -eq 'script') { "irm $($item.Package) | iex" } else { "winget install --id $($item.Package) -e" }
		Write-Host ($t.Failed -f $item.Name, $code, $manual) -ForegroundColor Red
	}
}

function Show-Group([string]$title, $items) {
	Write-Host ''
	Write-Host $title -ForegroundColor White
	$index = 1
	foreach ($item in $items) {
		$ok = Test-Installed $item.Command
		$status = if ($ok) { "[$($t.Installed)]" } else { "[$($t.Missing)]" }
		$color = if ($ok) { 'Green' } else { 'Yellow' }
		Write-Host ('  {0}. {1,-26} {2,-14}' -f $index, $item.Name, $status) -ForegroundColor $color -NoNewline
		Write-Host " $($item.Purpose)" -ForegroundColor DarkGray
		$index++
	}
}

Write-Host $t.Title -ForegroundColor Yellow
Write-Host ('=' * $t.Title.Length) -ForegroundColor Yellow

if (-not (Test-Path -LiteralPath $Requirements)) {
	Write-Host ($t.NoFile -f $Requirements) -ForegroundColor Red
	Read-Host $t.PressEnter | Out-Null
	exit 1
}

Update-SessionPath
$all = Read-Requirements $Requirements
$required = @($all | Where-Object { $_.Category -eq 'obrigatorio' })
$optional = @($all | Where-Object { $_.Category -eq 'opcional' })

# Required first: the Chat's agents start through npx, which comes with Node.js.
Show-Group $t.Required $required
$missingRequired = @($required | Where-Object { -not (Test-Installed $_.Command) })
Write-Host ''
if ($missingRequired.Count -eq 0) {
	Write-Host $t.AllRequiredOk -ForegroundColor Green
} elseif ((Read-Host $t.AskRequired).Trim().ToLower() -match $t.Yes) {
	foreach ($item in $missingRequired) {
		Install-Item $item
	}
}

Show-Group $t.Optional $optional
$missingOptional = @($optional | Where-Object { -not (Test-Installed $_.Command) })
Write-Host ''
if ($missingOptional.Count -eq 0) {
	Write-Host $t.AllOptionalOk -ForegroundColor Green
} else {
	$answer = (Read-Host $t.AskOptional).Trim().ToLower()
	$chosen = @()
	if ($answer -match $t.All) {
		$chosen = $missingOptional
	} elseif ($answer) {
		foreach ($part in $answer.Split(',')) {
			$number = 0
			if ([int]::TryParse($part.Trim(), [ref]$number) -and $number -ge 1 -and $number -le $optional.Count) {
				$chosen += $optional[$number - 1]
			}
		}
	}
	foreach ($item in $chosen) {
		Install-Item $item
	}
}

$present = @($optional | Where-Object { (Test-Installed $_.Command) -and $loginHints[$_.Command] })
if ($present.Count -gt 0) {
	Write-Host ''
	Write-Host $t.LoginTitle -ForegroundColor White
	foreach ($item in $present) {
		Write-Host ('  {0,-26} {1}' -f $item.Name, $loginHints[$item.Command])
	}
}

Write-Host ''
Write-Host $t.Restart -ForegroundColor Cyan
Write-Host $t.Again -ForegroundColor DarkGray
Write-Host ''
Read-Host $t.PressEnter | Out-Null

param(
  [switch]$AutoPassword,
  [switch]$TestGeneratorOnly
)
#Requires -Version 5.1
<#
  Thiết lập RustDesk Unattended Access (iPhone/Android -> Máy tính Windows, kết nối 1 lần, lần sau không hỏi lại).
  Chỉ sử dụng tham số CLI chính thức của RustDesk (--silent-install, --password, --option).
  -AutoPassword: tự sinh mật khẩu mạnh ngẫu nhiên (CSPRNG) dễ gõ trên bàn phím iPhone (1 chữ HOA đầu + 5 chữ thường + 4 số, không ký tự dễ nhầm),
  xác nhận daemon trả "Done!" rồi mở hộp thoại TopMost nổi trên mọi cửa sổ (0 lưu mật khẩu ra đĩa).
#>
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function New-StrongEasyPassword {
  # Chỉ chọn các chữ cái có hình dáng HOA vs thường khác biệt 100% (loại bỏ C/c, I/i, J/j, K/k, L/l/1, O/o/0, P/p, Q/q, S/s, U/u, V/v, W/w, X/x, Y/y, Z/z)
  $upper = 'ABDEFGHMNRT'
  $lower = 'abdefghmnrt'
  $digit = '23456789'
  $bytes = New-Object byte[] 16
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  # Định dạng tối ưu cho bàn phím iPhone: 1 chữ HOA đầu + 5 chữ thường + 4 chữ số (10 ký tự, không phải bật/tắt Shift và 123 nhiều lần)
  $chars = New-Object System.Collections.Generic.List[char]
  $chars.Add($upper[$bytes[0] % $upper.Length])
  for ($i = 1; $i -le 5; $i++) {
    $chars.Add($lower[$bytes[$i] % $lower.Length])
  }
  for ($i = 6; $i -le 9; $i++) {
    $chars.Add($digit[$bytes[$i] % $digit.Length])
  }
  return -join $chars
}

if ($TestGeneratorOnly) {
  $sample = New-StrongEasyPassword
  if ($sample -notmatch '^[ABDEFGHMNRT][abdefghmnrt]{5}[23456789]{4}$') {
    Write-Error 'Generator format mismatch'
    exit 1
  }
  Write-Output 'GENERATOR_OK'
  exit 0
}

# Tự xin quyền Administrator qua hộp thoại UAC chính thức của Windows nếu đang chạy quyền thường (bật -STA cho WinForms & Clipboard)
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  $autoFlag = if ($AutoPassword) { ' -AutoPassword' } else { '' }
  $cmdLine = "-NoProfile -STA -ExecutionPolicy Bypass -File `"$PSCommandPath`"$autoFlag"
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $cmdLine
  exit 0
}

function Show-TopMostCredentialCard([string]$MachineId, [string]$LanIp, [string]$PlainPw) {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [System.Windows.Forms.Application]::EnableVisualStyles()
  try { [System.Windows.Forms.Clipboard]::SetText($PlainPw) } catch { }

  $bgDark   = [System.Drawing.Color]::FromArgb(14, 22, 20)
  $bgCard   = [System.Drawing.Color]::FromArgb(22, 36, 32)
  $fgWhite  = [System.Drawing.Color]::FromArgb(240, 250, 246)
  $fgMuted  = [System.Drawing.Color]::FromArgb(168, 196, 186)
  $fgGreen  = [System.Drawing.Color]::FromArgb(52, 211, 153)
  $fgYellow = [System.Drawing.Color]::FromArgb(253, 224, 71)
  $btnGreen = [System.Drawing.Color]::FromArgb(16, 185, 129)
  $btnSlate = [System.Drawing.Color]::FromArgb(45, 65, 58)

  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'RustDesk 1 Chạm — ID & Mật khẩu cố định (iPhone -> Máy tính)'
  $form.Size = New-Object System.Drawing.Size(600, 445)
  $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.TopMost = $true
  $form.BackColor = $bgDark
  $form.ForeColor = $fgWhite

  $lblTitle = New-Object System.Windows.Forms.Label
  $lblTitle.Text = '✓ ĐÃ BẬT KẾT NỐI 1 CHẠM KHÔNG HỎI LẠI (SERVICE 24/7)'
  $lblTitle.Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)
  $lblTitle.ForeColor = $fgGreen
  $lblTitle.Location = New-Object System.Drawing.Point(24, 18)
  $lblTitle.Size = New-Object System.Drawing.Size(540, 26)
  $form.Controls.Add($lblTitle)

  $lanNote = if ($LanIp) { "   (hoặc IP LAN chung Wi-Fi: $LanIp)" } else { '' }
  $lblIdCap = New-Object System.Windows.Forms.Label
  $lblIdCap.Text = "1. ID Máy tính nhập trên iPhone:$lanNote"
  $lblIdCap.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Regular)
  $lblIdCap.ForeColor = $fgMuted
  $lblIdCap.Location = New-Object System.Drawing.Point(24, 52)
  $lblIdCap.Size = New-Object System.Drawing.Size(540, 22)
  $form.Controls.Add($lblIdCap)

  $txtId = New-Object System.Windows.Forms.TextBox
  $txtId.Text = $MachineId
  $txtId.ReadOnly = $true
  $txtId.BorderStyle = 'FixedSingle'
  $txtId.BackColor = $bgCard
  $txtId.ForeColor = $fgWhite
  $txtId.Font = New-Object System.Drawing.Font('Consolas', 20, [System.Drawing.FontStyle]::Bold)
  $txtId.Location = New-Object System.Drawing.Point(24, 76)
  $txtId.Size = New-Object System.Drawing.Size(536, 42)
  $form.Controls.Add($txtId)

  $lblPwCap = New-Object System.Windows.Forms.Label
  $lblPwCap.Text = '2. MẬT KHẨU CỐ ĐỊNH MỚI (1 chữ HOA đầu + 5 chữ thường + 4 số):'
  $lblPwCap.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
  $lblPwCap.ForeColor = $fgYellow
  $lblPwCap.Location = New-Object System.Drawing.Point(24, 130)
  $lblPwCap.Size = New-Object System.Drawing.Size(540, 22)
  $form.Controls.Add($lblPwCap)

  $txtPw = New-Object System.Windows.Forms.TextBox
  $txtPw.Text = $PlainPw
  $txtPw.ReadOnly = $true
  $txtPw.BorderStyle = 'FixedSingle'
  $txtPw.BackColor = $bgCard
  $txtPw.ForeColor = $fgYellow
  $txtPw.Font = New-Object System.Drawing.Font('Consolas', 24, [System.Drawing.FontStyle]::Bold)
  $txtPw.Location = New-Object System.Drawing.Point(24, 155)
  $txtPw.Size = New-Object System.Drawing.Size(536, 48)
  $form.Controls.Add($txtPw)

  $lblGuide = New-Object System.Windows.Forms.Label
  $lblGuide.Text = "Kết nối 3 chiều (Điện thoại <-> Máy Nhà <-> Máy Công Ty):`r`n" +
                   "• Điện thoại (iPhone/Android) -> nhập ID $MachineId + mật khẩu vàng ở trên -> bật 'Remember password'.`r`n" +
                   "• Máy tính kia -> mở tab Favorites (Yêu thích, đã tự ghim sẵn thẻ máy đối diện) -> nhập mật khẩu 1 lần & bật 'Remember password'.`r`n" +
                   "• Từ lần sau cả Điện thoại, Máy Nhà và Máy Công Ty đều chạm 1 lần vào thẳng 24/7 (kể cả màn hình khóa)!"
  $lblGuide.Font = New-Object System.Drawing.Font('Segoe UI', 9.5, [System.Drawing.FontStyle]::Regular)
  $lblGuide.ForeColor = $fgWhite
  $lblGuide.Location = New-Object System.Drawing.Point(24, 216)
  $lblGuide.Size = New-Object System.Drawing.Size(540, 108)
  $form.Controls.Add($lblGuide)

  $btnCopy = New-Object System.Windows.Forms.Button
  $btnCopy.Text = 'Copy lại mật khẩu (PC)'
  $btnCopy.Font = New-Object System.Drawing.Font('Segoe UI', 10, [System.Drawing.FontStyle]::Bold)
  $btnCopy.BackColor = $btnSlate
  $btnCopy.ForeColor = $fgWhite
  $btnCopy.FlatStyle = 'Flat'
  $btnCopy.Location = New-Object System.Drawing.Point(24, 340)
  $btnCopy.Size = New-Object System.Drawing.Size(220, 44)
  $btnCopy.Add_Click({
    try {
      [System.Windows.Forms.Clipboard]::SetText($PlainPw)
      $btnCopy.Text = '✓ Đã copy vào Clipboard!'
    } catch { }
  })
  $form.Controls.Add($btnCopy)

  $btnDone = New-Object System.Windows.Forms.Button
  $btnDone.Text = 'Đã kết nối iPhone xong — Đóng'
  $btnDone.Font = New-Object System.Drawing.Font('Segoe UI', 10.5, [System.Drawing.FontStyle]::Bold)
  $btnDone.BackColor = $btnGreen
  $btnDone.ForeColor = [System.Drawing.Color]::FromArgb(6, 20, 14)
  $btnDone.FlatStyle = 'Flat'
  $btnDone.Location = New-Object System.Drawing.Point(260, 340)
  $btnDone.Size = New-Object System.Drawing.Size(300, 44)
  $btnDone.Add_Click({ $form.Close() })
  $form.Controls.Add($btnDone)

  $form.Add_Shown({
    $form.Activate()
    $txtPw.SelectAll()
    $txtPw.Focus()
  })

  [void]$form.ShowDialog()
  $txtPw.Text = ''
  $form.Dispose()
}

try {
  $installedExe = 'C:\Program Files\RustDesk\rustdesk.exe'
  $portableExe  = Join-Path $env:LOCALAPPDATA 'RustDesk\rustdesk.exe'
  $userCfgDir   = Join-Path $env:APPDATA 'RustDesk\config'

  Write-Host '================================================================' -ForegroundColor Green
  Write-Host '  THIẾT LẬP RUSTDESK TỰ ĐỘNG — iPhone -> PC KHÔNG HỎI LẠI' -ForegroundColor Green
  Write-Host '================================================================' -ForegroundColor Green
  Write-Host ''

  # Bước 1: Cài đặt RustDesk Windows Service nếu chưa cài (tự động tải bản chính thức x86_64 nếu máy mới chưa có sẵn)
  if (-not (Test-Path $installedExe)) {
    if (-not (Test-Path $portableExe)) {
      $dlCandidate = Get-ChildItem -Path (Join-Path $env:USERPROFILE 'Downloads') -Filter 'rustdesk*x86_64*.exe' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($dlCandidate) {
        $portableExe = $dlCandidate.FullName
      } else {
        Write-Host '[1/3] Máy này chưa có RustDesk — đang tải bản cài chính thức mới nhất từ GitHub RustDesk...' -ForegroundColor Cyan
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/rustdesk/rustdesk/releases/latest' -Headers @{ 'User-Agent' = 'LNL-RustDesk-Setup' } -TimeoutSec 20
        $asset = $rel.assets | Where-Object { $_.name -match '^rustdesk-[0-9.]+-x86_64\.exe$' } | Select-Object -First 1
        if (-not $asset) {
          throw 'Không tìm thấy gói cài rustdesk-x86_64.exe trên GitHub Releases.'
        }
        $tmpExe = Join-Path $env:TEMP $asset.name
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmpExe -UseBasicParsing -TimeoutSec 120
        if (-not (Test-Path $tmpExe) -or (Get-Item $tmpExe).Length -lt 5MB) {
          throw 'Tải gói cài RustDesk chưa hoàn tất hoặc dung lượng không hợp lệ.'
        }
        $portableExe = $tmpExe
      }
    }
    Write-Host '[1/3] Đang cài RustDesk thành Windows Service (tự chạy 24/7 + đi qua màn hình khóa)...' -ForegroundColor Cyan
    # Không dùng -Wait vì --silent-install tự mở luôn tray rustdesk.exe chạy nền sau khi cài xong
    Start-Process -FilePath $portableExe -ArgumentList '--silent-install'
    for ($i = 0; $i -lt 45; $i++) {
      $svcNow = Get-Service 'RustDesk' -ErrorAction SilentlyContinue
      if ((Test-Path $installedExe) -and $svcNow -and $svcNow.Status -eq 'Running') { break }
      Start-Sleep -Seconds 1
    }
  } else {
    Write-Host '[1/3] RustDesk Windows Service đã cài sẵn — đang kiểm tra trạng thái Running...' -ForegroundColor Green
  }

  # Tắt tự ngủ (Sleep) khi cắm điện để máy luôn Online 24/7 đón kết nối từ iPhone (vẫn giữ tắt màn hình tiết kiệm điện)
  try { & powercfg.exe /change standby-timeout-ac 0 | Out-Null } catch { }

  # Tự đăng ký MCP Server vào Antigravity, Claude Code và Codex + đồng bộ danh bạ 2 chiều Máy Công Ty <-> Máy Nhà
  $regScript = Join-Path $PSScriptRoot 'register-mcp.cjs'
  $mcpScript = Join-Path $PSScriptRoot 'rustdesk-mcp.cjs'
  $nodeCmd = Get-Command 'node.exe' -ErrorAction SilentlyContinue
  if ($nodeCmd -and (Test-Path $regScript)) {
    try { & $nodeCmd.Source $regScript | Out-Null } catch { }
  }

  if (-not (Test-Path $installedExe)) {
    Write-Host 'Chưa thấy bản cài tại C:\Program Files\RustDesk\rustdesk.exe. Hãy bấm nút Install trong cửa sổ RustDesk rồi chạy lại.' -ForegroundColor Yellow
    Read-Host 'Nhấn Enter để đóng'
    exit 1
  }

  $svc = Get-Service 'RustDesk' -ErrorAction SilentlyContinue
  if ($svc -and $svc.Status -ne 'Running') {
    Start-Service 'RustDesk'
    Start-Sleep -Seconds 2
  }

  # Bước 2: Tự sinh mật khẩu mạnh dễ gõ (-AutoPassword) hoặc người dùng tự nhập
  $displayAutoPw = ''
  if ($AutoPassword) {
    $pw1 = New-StrongEasyPassword
    $displayAutoPw = $pw1
    Write-Host '[2/3] Đã tạo Mật khẩu cố định mới (10 ký tự rõ ràng, không có ký tự dễ nhầm).' -ForegroundColor Green
  } else {
    $sec1 = Read-Host '[2/3] Nhập MẬT KHẨU CỐ ĐỊNH (hoặc nhấn Enter luôn để tự sinh mật khẩu mạnh tự động)' -AsSecureString
    $b1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec1)
    $pw1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto($b1)
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b1)
    if ([string]::IsNullOrWhiteSpace($pw1)) {
      $pw1 = New-StrongEasyPassword
      $displayAutoPw = $pw1
      Write-Host '  -> Đã tự động sinh mật khẩu cố định mới.' -ForegroundColor Green
    } elseif ($pw1.Length -lt 8) {
      Write-Host '  -> Mật khẩu dưới 8 ký tự, tự động chuyển sang sinh mật khẩu mạnh 10 ký tự.' -ForegroundColor Yellow
      $pw1 = New-StrongEasyPassword
      $displayAutoPw = $pw1
    }
  }

  Write-Host '[3/3] Đang ghi mật khẩu cố định vào RustDesk Daemon và xác nhận ACK Done!...' -ForegroundColor Cyan
  $pwAck = $false
  $lastPwOut = ''
  for ($attempt = 0; $attempt -lt 6; $attempt++) {
    $svcNow = Get-Service 'RustDesk' -ErrorAction SilentlyContinue
    if ($svcNow -and $svcNow.Status -ne 'Running') {
      Start-Service 'RustDesk' -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 2
    }
    $lastPwOut = (& $installedExe --password $pw1 2>&1 | Out-String).Trim()
    if ($lastPwOut -match '(?m)^Done!$') {
      $pwAck = $true
      break
    }
    Start-Sleep -Seconds 1
  }
  $pw1 = $null

  if (-not $pwAck) {
    throw "RustDesk Daemon chưa xác nhận đổi mật khẩu cố định (phản hồi: $lastPwOut)."
  }

  & $installedExe --option approve-mode password | Out-Null
  & $installedExe --option verification-method use-permanent-password | Out-Null
  & $installedExe --option enable-trusted-devices Y | Out-Null
  & $installedExe --option direct-server Y | Out-Null
  & $installedExe --option enable-lan-discovery Y | Out-Null

  Start-Sleep -Milliseconds 500
  $rdId       = (& $installedExe --get-id | Out-String).Trim()
  $optApprove = (& $installedExe --option approve-mode | Out-String).Trim()
  $optVerify  = (& $installedExe --option verification-method | Out-String).Trim()
  $optTrusted = (& $installedExe --option enable-trusted-devices | Out-String).Trim()
  $optDirect  = (& $installedExe --option direct-server | Out-String).Trim()
  $optLan     = (& $installedExe --option enable-lan-discovery | Out-String).Trim()
  $lanIp      = (& $installedExe --option local-ip-addr | Out-String).Trim()

  # Ghi tệp đánh dấu trạng thái KHÔNG CHỨA MẬT KHẨU để MCP rustdesk_status đọc nhanh không cần quyền Admin
  try {
    New-Item -ItemType Directory -Path $userCfgDir -Force | Out-Null
    $marker = [ordered]@{
      verifiedAt           = (Get-Date).ToString('o')
      id                   = $rdId
      lanIp                = $lanIp
      permanentPasswordSet = $true
      daemonAckDone        = $true
      approveMode          = if ($optApprove) { $optApprove } else { 'password' }
      verificationMethod   = if ($optVerify) { $optVerify } else { 'use-permanent-password' }
      trustedDevices       = if ($optTrusted) { $optTrusted } else { 'Y' }
      directServer         = if ($optDirect) { $optDirect } else { 'Y' }
      lanDiscovery         = if ($optLan) { $optLan } else { 'Y' }
    }
    $marker | ConvertTo-Json | Set-Content -Path (Join-Path $userCfgDir 'lnl-unattended-status.json') -Encoding UTF8
  } catch { }

  # Đồng bộ ID máy hiện tại vào mcp/devices.json và tự động ghim thẻ máy đối diện (Công Ty <-> Nhà) vào Favorites
  if ($nodeCmd -and (Test-Path $mcpScript)) {
    try {
      $meshOut = & $nodeCmd.Source $mcpScript --sync-mesh 2>$null | Out-String
      if ($meshOut) { Write-Host "  Đã đồng bộ danh bạ Yêu thích 2 chiều (Công Ty <-> Nhà)." -ForegroundColor Cyan }
    } catch { }
  }

  Write-Host ''
  Write-Host '==================== HOÀN TẤT 100% (ACK: Done!) ====================' -ForegroundColor Green
  Write-Host "  ID máy tính (nhập trên iPhone) : $rdId" -ForegroundColor White
  if ($displayAutoPw) {
    Write-Host "  MẬT KHẨU CỐ ĐỊNH MỚI           : $displayAutoPw" -ForegroundColor Yellow
  }
  Write-Host "  RustDesk Windows Service       : $((Get-Service 'RustDesk').Status) (tự chạy 24/7)" -ForegroundColor White
  Write-Host "  Chế độ tự vào không hỏi lại    : $optApprove / $optVerify (Trusted: $optTrusted)" -ForegroundColor White
  Write-Host '====================================================================' -ForegroundColor Green

  if ($displayAutoPw) {
    Show-TopMostCredentialCard -MachineId $rdId -LanIp $lanIp -PlainPw $displayAutoPw
    $displayAutoPw = $null
  } else {
    Read-Host 'Đã cập nhật mật khẩu cố định thành công! Nhấn Enter để đóng cửa sổ này'
  }
} catch {
  $displayAutoPw = $null
  Write-Host ''
  Write-Host "Lỗi khi thiết lập: $($_.Exception.Message)" -ForegroundColor Red
  try {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show(
      "Lỗi khi thiết lập RustDesk:`r`n$($_.Exception.Message)",
      'RustDesk — Lỗi thiết lập',
      [System.Windows.Forms.MessageBoxButtons]::OK,
      [System.Windows.Forms.MessageBoxIcon]::Error
    ) | Out-Null
  } catch {
    Read-Host 'Nhấn Enter để đóng cửa sổ này'
  }
  exit 1
}

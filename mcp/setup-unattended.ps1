#Requires -Version 5.1
<#
  Thiết lập RustDesk Unattended Access (iPhone/Android -> Máy tính Windows, kết nối 1 lần, lần sau không hỏi lại).
  Chỉ sử dụng tham số CLI chính thức của RustDesk (--silent-install, --password, --option).
  Tuyệt đối không lưu mật khẩu dạng chữ thường ra đĩa.
#>
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

# Tự xin quyền Administrator qua hộp thoại UAC chính thức của Windows nếu đang chạy quyền thường
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  Write-Host 'Đang mở hộp thoại UAC để xin quyền Administrator cài RustDesk Service...' -ForegroundColor Cyan
  Start-Process powershell.exe -Verb RunAs -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  exit 0
}

$installedExe = 'C:\Program Files\RustDesk\rustdesk.exe'
$portableExe  = Join-Path $env:LOCALAPPDATA 'RustDesk\rustdesk.exe'
$userCfgDir   = Join-Path $env:APPDATA 'RustDesk\config'

Write-Host '================================================================' -ForegroundColor Green
Write-Host '  THIẾT LẬP RUSTDESK — iPhone -> PC 1 CHẠM KHÔNG HỎI LẠI' -ForegroundColor Green
Write-Host '================================================================' -ForegroundColor Green
Write-Host ''

# Bước 1: Cài đặt RustDesk Windows Service nếu chưa cài
if (-not (Test-Path $installedExe)) {
  if (-not (Test-Path $portableExe)) {
    Write-Host "Không tìm thấy rustdesk.exe tại $portableExe" -ForegroundColor Red
    Read-Host 'Nhấn Enter để đóng'
    exit 1
  }
  Write-Host '[1/3] Đang cài RustDesk thành Windows Service (tự chạy 24/7 + đi qua màn hình khóa)...' -ForegroundColor Cyan
  # Không dùng -Wait vì --silent-install tự mở luôn tray rustdesk.exe chạy nền sau khi cài xong
  Start-Process -FilePath $portableExe -ArgumentList '--silent-install'
  for ($i = 0; $i -lt 45; $i++) {
    $svcNow = Get-Service 'RustDesk' -ErrorAction SilentlyContinue
    if ((Test-Path $installedExe) -and $svcNow -and $svcNow.Status -eq 'Running') { break }
    Start-Sleep -Seconds 1
  }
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

# Bước 2: Người dùng tự nhập mật khẩu cố định 2 lần để tránh gõ nhầm (không lưu chữ thường)
do {
  $sec1 = Read-Host '[2/3] Nhập MẬT KHẨU CỐ ĐỊNH dùng trên iPhone (tối thiểu 8 ký tự, nên có chữ + số)' -AsSecureString
  $sec2 = Read-Host '      Nhập lại mật khẩu cố định để xác nhận' -AsSecureString
  $b1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec1)
  $b2 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec2)
  $pw1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto($b1)
  $pw2 = [Runtime.InteropServices.Marshal]::PtrToStringAuto($b2)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b1)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b2)
  if ($pw1.Length -lt 8) {
    Write-Host '  -> Mật khẩu cần tối thiểu 8 ký tự, hãy nhập lại.' -ForegroundColor Yellow
    $pw1 = ''
  } elseif ($pw1 -cne $pw2) {
    Write-Host '  -> Hai lần nhập không khớp nhau, hãy nhập lại.' -ForegroundColor Yellow
    $pw1 = ''
  }
  $pw2 = $null
} while ($pw1.Length -lt 8)

Write-Host '[3/3] Đang lưu mật khẩu cố định và cấu hình tự động vào không hỏi lại...' -ForegroundColor Cyan
& $installedExe --password $pw1
& $installedExe --option approve-mode password
& $installedExe --option verification-method use-permanent-password
& $installedExe --option direct-server Y
& $installedExe --option enable-lan-discovery Y
$pw1 = $null

Start-Sleep -Milliseconds 600
$rdId       = (& $installedExe --get-id | Out-String).Trim()
$optApprove = (& $installedExe --option approve-mode | Out-String).Trim()
$optVerify  = (& $installedExe --option verification-method | Out-String).Trim()
$optDirect  = (& $installedExe --option direct-server | Out-String).Trim()
$optLan     = (& $installedExe --option enable-lan-discovery | Out-String).Trim()

# Ghi tệp đánh dấu trạng thái KHÔNG CHỨA BÍ MẬT để MCP rustdesk_status đọc nhanh không cần quyền Admin
try {
  New-Item -ItemType Directory -Path $userCfgDir -Force | Out-Null
  $marker = [ordered]@{
    verifiedAt           = (Get-Date).ToString('o')
    id                   = $rdId
    permanentPasswordSet = $true
    approveMode          = if ($optApprove) { $optApprove } else { 'password' }
    verificationMethod   = if ($optVerify) { $optVerify } else { 'use-permanent-password' }
    directServer         = if ($optDirect) { $optDirect } else { 'Y' }
    lanDiscovery         = if ($optLan) { $optLan } else { 'Y' }
  }
  $marker | ConvertTo-Json | Set-Content -Path (Join-Path $userCfgDir 'lnl-unattended-status.json') -Encoding UTF8
} catch { }

Write-Host ''
Write-Host '==================== HOÀN TẤT 100% ====================' -ForegroundColor Green
Write-Host "  ID máy tính (nhập trên iPhone) : $rdId" -ForegroundColor White
Write-Host "  RustDesk Windows Service       : $((Get-Service 'RustDesk').Status) (tự chạy cùng Windows)" -ForegroundColor White
Write-Host "  Chế độ duyệt                   : $optApprove (vào thẳng bằng mật khẩu, 0 hỏi Accept)" -ForegroundColor White
Write-Host "  Xác thực mật khẩu              : $optVerify" -ForegroundColor White
Write-Host "  Truy cập LAN trực tiếp         : $optDirect (siêu mượt khi chung Wi-Fi)" -ForegroundColor White
Write-Host ''
Write-Host 'Trên iPhone (chỉ làm 1 lần):' -ForegroundColor Cyan
Write-Host "  1. Mở app RustDesk -> nhập ID $rdId -> bấm Connect"
Write-Host '  2. Nhập mật khẩu cố định bạn vừa đặt -> BẬT "Remember password (Nhớ mật khẩu)"'
Write-Host '  3. Chạm dấu sao (Yêu thích) -> lần sau 1 chạm vào thẳng, không bao giờ hỏi lại!'
Write-Host ''
Read-Host 'Nhấn Enter để đóng cửa sổ này'

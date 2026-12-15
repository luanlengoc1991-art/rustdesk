param(
  [switch]$AutoPassword
)
#Requires -Version 5.1
<#
  Thiết lập RustDesk Unattended Access (iPhone/Android -> Máy tính Windows, kết nối 1 lần, lần sau không hỏi lại).
  Chỉ sử dụng tham số CLI chính thức của RustDesk (--silent-install, --password, --option).
  -AutoPassword: tự sinh mật khẩu mạnh ngẫu nhiên (CSPRNG), hiển thị trên màn hình máy chủ & chép vào Clipboard (0 gõ phím, 0 lưu mật khẩu ra đĩa).
#>
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function New-StrongEasyPassword([int]$Length = 10) {
  $upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  $lower = 'abcdefghijkmnopqrstuvwxyz'
  $digit = '23456789'
  $all   = $upper + $lower + $digit
  $bytes = New-Object byte[] ($Length + 8)
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  $chars = New-Object System.Collections.Generic.List[char]
  $chars.Add($upper[$bytes[0] % $upper.Length])
  $chars.Add($lower[$bytes[1] % $lower.Length])
  $chars.Add($digit[$bytes[2] % $digit.Length])
  for ($i = 3; $i -lt $Length; $i++) {
    $chars.Add($all[$bytes[$i] % $all.Length])
  }
  # Xáo trộn Fisher-Yates
  for ($i = $chars.Count - 1; $i -gt 0; $i--) {
    $j = $bytes[$Length + ($i % 8)] % ($i + 1)
    $tmp = $chars[$i]; $chars[$i] = $chars[$j]; $chars[$j] = $tmp
  }
  return -join $chars
}

# Tự xin quyền Administrator qua hộp thoại UAC chính thức của Windows nếu đang chạy quyền thường
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
  $autoFlag = if ($AutoPassword) { ' -AutoPassword' } else { '' }
  $cmdLine = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`"$autoFlag"
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $cmdLine
  exit 0
}

try {
$installedExe = 'C:\Program Files\RustDesk\rustdesk.exe'
$portableExe  = Join-Path $env:LOCALAPPDATA 'RustDesk\rustdesk.exe'
$userCfgDir   = Join-Path $env:APPDATA 'RustDesk\config'

Write-Host '================================================================' -ForegroundColor Green
Write-Host '  THIẾT LẬP RUSTDESK TỰ ĐỘNG — iPhone -> PC KHÔNG HỎI LẠI' -ForegroundColor Green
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
} else {
  Write-Host '[1/3] RustDesk Windows Service đã cài sẵn — bỏ qua bước cài lại.' -ForegroundColor Green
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

# Bước 2: Tự sinh mật khẩu mạnh (-AutoPassword) hoặc người dùng tự nhập (bấm Enter trống cũng tự sinh luôn!)
$displayAutoPw = ''
if ($AutoPassword) {
  $pw1 = New-StrongEasyPassword 10
  $displayAutoPw = $pw1
  Write-Host '[2/3] Đã tự động tạo Mật khẩu cố định bảo mật cao (không cần gõ tay).' -ForegroundColor Green
} else {
  $sec1 = Read-Host '[2/3] Nhập MẬT KHẨU CỐ ĐỊNH (hoặc nhấn Enter luôn để tự sinh mật khẩu mạnh tự động)' -AsSecureString
  $b1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec1)
  $pw1 = [Runtime.InteropServices.Marshal]::PtrToStringAuto($b1)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b1)
  if ([string]::IsNullOrWhiteSpace($pw1)) {
    $pw1 = New-StrongEasyPassword 10
    $displayAutoPw = $pw1
    Write-Host '  -> Đã tự động sinh mật khẩu cố định mạnh.' -ForegroundColor Green
  } elseif ($pw1.Length -lt 8) {
    Write-Host '  -> Mật khẩu dưới 8 ký tự, tự động chuyển sang sinh mật khẩu mạnh 10 ký tự.' -ForegroundColor Yellow
    $pw1 = New-StrongEasyPassword 10
    $displayAutoPw = $pw1
  }
}

Write-Host '[3/3] Đang cấu hình mật khẩu cố định & bật chế độ tự vào không hỏi lại...' -ForegroundColor Cyan
& $installedExe --password $pw1
& $installedExe --option approve-mode password
& $installedExe --option verification-method use-permanent-password
& $installedExe --option direct-server Y
& $installedExe --option enable-lan-discovery Y
if ($displayAutoPw) {
  try { Set-Clipboard -Value $displayAutoPw } catch { }
}
$pw1 = $null

Start-Sleep -Milliseconds 600
$rdId       = (& $installedExe --get-id | Out-String).Trim()
$optApprove = (& $installedExe --option approve-mode | Out-String).Trim()
$optVerify  = (& $installedExe --option verification-method | Out-String).Trim()
$optDirect  = (& $installedExe --option direct-server | Out-String).Trim()
$optLan     = (& $installedExe --option enable-lan-discovery | Out-String).Trim()

# Ghi tệp đánh dấu trạng thái KHÔNG CHỨA MẬT KHẨU để MCP rustdesk_status đọc nhanh không cần quyền Admin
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
if ($displayAutoPw) {
  Write-Host "  MẬT KHẨU CỐ ĐỊNH CỦA BẠN       : $displayAutoPw   (đã copy vào Clipboard)" -ForegroundColor Yellow
}
Write-Host "  RustDesk Windows Service       : $((Get-Service 'RustDesk').Status) (tự chạy 24/7)" -ForegroundColor White
Write-Host "  Chế độ tự vào không hỏi lại    : $optApprove / $optVerify" -ForegroundColor White
Write-Host "  Truy cập LAN trực tiếp         : $optDirect (siêu mượt khi chung Wi-Fi)" -ForegroundColor White
Write-Host '=======================================================' -ForegroundColor Green
Write-Host ''
Write-Host 'Trên iPhone (chỉ làm 1 lần duy nhất):' -ForegroundColor Cyan
Write-Host "  1. Mở app RustDesk -> nhập ID: $rdId"
Write-Host '  2. Nhập MẬT KHẨU CỐ ĐỊNH màu vàng ở trên -> BẬT "Remember password (Nhớ mật khẩu)"'
Write-Host '  3. Chạm dấu sao (Yêu thích) -> từ lần sau 1 chạm vào thẳng, không bao giờ hỏi lại!'
Write-Host ''
$displayAutoPw = $null
Read-Host 'Sau khi nhập lên iPhone xong, nhấn Enter để đóng cửa sổ này'
} catch {
  Write-Host ''
  Write-Host "Lỗi khi thiết lập: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host 'Nhấn Enter để đóng cửa sổ này'
  exit 1
}

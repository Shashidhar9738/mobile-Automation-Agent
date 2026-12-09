# Creates realistic test-case spreadsheets with real Microsoft Excel (COM automation).
# Run once:  powershell -NoProfile -ExecutionPolicy Bypass -File make-testcase-files.ps1
$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot 'testcases'
New-Item -ItemType Directory -Force $out | Out-Null
$xl = New-Object -ComObject Excel.Application
$xl.Visible = $false; $xl.DisplayAlerts = $false
try {
  $wb = $xl.Workbooks.Add()
  while ($wb.Worksheets.Count -lt 3) { $wb.Worksheets.Add([Type]::Missing, $wb.Worksheets.Item($wb.Worksheets.Count)) | Out-Null }
  $ws = $wb.Worksheets.Item(1); $ws.Name = 'Consumer'
  $ws.Cells.NumberFormat = '@'   # everything literal text (so "-" or "=" never become formulas)

  $ws.Cells.Item(1,1).Value2 = 'Acme Consumer - Account Top-up test cases'
  $ws.Range('A1:L1').Merge() | Out-Null
  $headers = @('SI No','Module','Sub-module','Test Case ID','Description','Pre-requisite','Steps','Test Data','Expected','Priority','Polarity','Created')
  for ($c = 0; $c -lt $headers.Count; $c++) { $ws.Cells.Item(3, $c + 1).Value2 = $headers[$c] }

  $rows = @(
    @('1','Account Top-up','Recharge','ACME_TOPUP_01','To verify  the top-up screen opens ','User is registered (status SY1)',"1. Launch the app`n2. Log in with valid mobile number and PIN`n3. Tap Account Top-up",'User: SY1','Account Top-up screen is displayed','High','Positive',''),
    @('2','Account Top-up','Recharge','ACME_TOPUP_02','To verify amount ≥ 10 & < 1,000 MAD is accepted','Logged in','Enter amount 500','Amount: 500','Next button is enabled','Medium','Boundary',''),
    @('3','Account Top-up','Confirm','ACME_TOPUP_03','Vérifier the full top-up flow','Logged in','Tap Next','','Summary screen is shown','High','Positive',''),
    @('', '', '', '', '', '', 'Enter PIN', 'PIN: from test data', 'PIN accepted', '', '', ''),
    @('', '', '', '', '', '', 'Tap Confirm', '', 'Top-Up Successful message is displayed', '', '', ''),
    @('4','Account Top-up','Validation','ACME_TOPUP_04','To verify empty amount','Logged in','Leave amount empty and tap Next','','','Low','Negative',''),
    @('5','Account Top-up','Validation','ACME_TOPUP_04','Duplicate ID on purpose','Logged in','Tap Next','','Error shown','Low','Negative','')
  )
  $r = 4
  foreach ($row in $rows) { for ($c = 0; $c -lt $row.Count; $c++) { if ($row[$c] -ne '') { $ws.Cells.Item($r, $c + 1).Value2 = $row[$c] } }; $r++ }
  # case 3 spans rows 6-8: merge its single-value columns like real teams do
  foreach ($col in @('A','B','C','D','E','F','J','K','L')) { $ws.Range("$($col)6:$($col)8").Merge() | Out-Null }
  # a real date cell
  $ws.Range('L4').NumberFormat = 'dd/mm/yyyy'; $ws.Range('L4').Value2 = 46345   # 2026-11-19

  $ws2 = $wb.Worksheets.Item(2); $ws2.Name = 'Merchant'; $ws2.Cells.NumberFormat = '@'
  $h2 = @('TC ID','Title','Test Steps','Expected Result')
  for ($c = 0; $c -lt 4; $c++) { $ws2.Cells.Item(1, $c + 1).Value2 = $h2[$c] }
  $ws2.Cells.Item(2,1).Value2 = 'MER_01'; $ws2.Cells.Item(2,2).Value2 = 'Merchant login'; $ws2.Cells.Item(2,3).Value2 = "Open app`nLog in as merchant"; $ws2.Cells.Item(2,4).Value2 = 'Merchant home is shown'

  $ws3 = $wb.Worksheets.Item(3); $ws3.Name = 'Lookup'; $ws3.Cells.Item(1,1).Value2 = 'hidden helper data'; $ws3.Visible = 0

  $ws.Activate()
  $wb.SaveAs((Join-Path $out 'acme-testcases.xlsx'), 51)
  $wb.SaveAs((Join-Path $out 'acme-testcases.ods'), 60)
  $wb.SaveAs((Join-Path $out 'acme-consumer-utf8.csv'), 62)
  $wb.SaveAs((Join-Path $out 'acme-consumer-ansi.csv'), 6)
  $wb.Close($false)
} finally {
  $xl.Quit(); [System.Runtime.InteropServices.Marshal]::ReleaseComObject($xl) | Out-Null
}
Get-ChildItem $out | Select-Object Name, Length

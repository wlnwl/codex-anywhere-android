$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
$env:JAVA_HOME='C:\Program Files\Java\jdk-21'
$sdk="$env:LOCALAPPDATA\Android\Sdk"
$bt="$sdk\build-tools\35.0.0"
$jar="$sdk\platforms\android-35\android.jar"
$manifest=[xml](Get-Content -LiteralPath AndroidManifest.xml -Raw)
$version=$manifest.DocumentElement.GetAttribute('versionName','http://schemas.android.com/apk/res/android')
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Missing or invalid Android versionName.' }
$apk="out/AIAnywhere-$version.apk"
Remove-Item -Recurse -Force out/classes,out/dex -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force res,out/classes,out/dex | Out-Null
& "$bt\aapt.exe" package -f -M AndroidManifest.xml -S res -A assets -I $jar -F out/base.apk
if ($LASTEXITCODE -ne 0) { throw 'Android packaging failed.' }
javac -encoding UTF-8 -source 8 -target 8 -classpath "$jar;libs/zxing-core-3.5.3.jar" -d out/classes src/local/ai/anywhere/*.java
if ($LASTEXITCODE -ne 0) { throw 'Java compilation failed.' }
$classes=(Get-ChildItem out/classes -Recurse -Filter *.class).FullName
& "$bt\d8.bat" --lib $jar --output out/dex $classes libs/zxing-core-3.5.3.jar
if ($LASTEXITCODE -ne 0) { throw 'DEX compilation failed.' }
Copy-Item out/base.apk out/unsigned.apk -Force
Push-Location out/dex
& "$bt\aapt.exe" add ../unsigned.apk classes.dex
if ($LASTEXITCODE -ne 0) { throw 'Android packaging failed.' }
Pop-Location
& "$bt\zipalign.exe" -f 4 out/unsigned.apk out/aligned.apk
if ($LASTEXITCODE -ne 0) { throw 'APK alignment failed.' }
$keytool=Join-Path $env:JAVA_HOME bin/keytool.exe
if(!(Test-Path out/development.jks)){& $keytool -genkeypair -keystore out/development.jks -storepass android -keypass android -alias development -dname 'CN=AI Anywhere Local' -keyalg RSA -validity 3650}
& "$bt\apksigner.bat" sign --ks out/development.jks --ks-pass pass:android --out $apk out/aligned.apk
if ($LASTEXITCODE -ne 0) { throw 'APK signing or verification failed.' }
& "$bt\apksigner.bat" verify $apk
if ($LASTEXITCODE -ne 0) { throw 'APK signing or verification failed.' }

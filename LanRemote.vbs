Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
pythonw = scriptDir & "\.venv\Scripts\pythonw.exe"
appPy = scriptDir & "\host\app.py"
WshShell.CurrentDirectory = scriptDir
WshShell.Run """" & pythonw & """ """ & appPy & """", 0, False

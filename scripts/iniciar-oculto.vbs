' Inicia o sistema SEM janela preta (usado pelo Agendador de Tarefas do Windows).
' Espera o Node terminar e devolve o mesmo código de saída: assim o Windows
' sabe quando o sistema caiu e pode reiniciá-lo.
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
pasta = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = pasta
codigo = shell.Run("node src\index.js", 0, True)
WScript.Quit codigo

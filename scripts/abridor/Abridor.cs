// "AutomacaoTarefa.exe": clique duplo para abrir o painel.
// 1. Se o sistema já está rodando, só abre o painel no navegador.
// 2. Se não está, liga o sistema escondido (mesmo jeito do início automático),
//    espera o painel responder e então abre.
// Compilado por scripts\criar-exe.ps1 com o compilador que já vem no Windows.
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

class Abridor
{
    const string Painel = "http://127.0.0.1:3210";

    static bool PainelResponde()
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Painel + "/api/eu");
            req.Timeout = 1500;
            using (var r = (HttpWebResponse)req.GetResponse()) return r.StatusCode == HttpStatusCode.OK;
        }
        catch { return false; }
    }

    [STAThread]
    static void Main()
    {
        string pasta = AppDomain.CurrentDomain.BaseDirectory;
        if (!PainelResponde())
        {
            string vbs = Path.Combine(pasta, "scripts", "iniciar-oculto.vbs");
            if (!File.Exists(vbs))
            {
                MessageBox.Show("Não achei " + vbs + ".\nO AutomacaoTarefa.exe precisa ficar na pasta do projeto.",
                    "Automações", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return;
            }
            Process.Start(new ProcessStartInfo("wscript.exe", "\"" + vbs + "\"")
            {
                WorkingDirectory = pasta,
                UseShellExecute = false,
                CreateNoWindow = true,
            });
            // Espera até 40s o sistema subir.
            bool subiu = false;
            for (int i = 0; i < 80 && !subiu; i++) { Thread.Sleep(500); subiu = PainelResponde(); }
            if (!subiu)
            {
                string logs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AutomacaoTarefa", "logs");
                MessageBox.Show("O sistema não respondeu em 40 segundos.\nVeja o log do dia em:\n" + logs,
                    "Automações", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
        }
        Process.Start(new ProcessStartInfo(Painel) { UseShellExecute = true });
    }
}

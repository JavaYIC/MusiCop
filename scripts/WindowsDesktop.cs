// Local Windows maintenance only. Build as a GUI executable with the in-box
// .NET Framework compiler. No shell commands, URLs or player arguments.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal static class WindowsDesktop
{
    [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint size, uint flags);

    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string App = Path.Combine(Local, @"Programs\musicop\MusiCop.exe");
    static readonly string Profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MusiCop");

    static void Require(bool ok, string message)
    {
        if (!ok) throw new InvalidOperationException(message);
    }

    // A packaged shell may see a redirected copy under LocalCache even if
    // the apparent path is the usual Roaming directory. Fail closed.
    static FileStream OpenPhysical(string path)
    {
        var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var actual = new StringBuilder(2048);
        if (GetFinalPathNameByHandle(file.SafeFileHandle, actual, (uint)actual.Capacity, 0) != 0 &&
            String.Equals(actual.ToString(), @"\\?\" + path, StringComparison.OrdinalIgnoreCase)) return file;
        file.Dispose();
        throw new InvalidOperationException("Unexpected file location.");
    }

    static bool Running()
    {
        foreach (var process in Process.GetProcessesByName("MusiCop"))
        using (process)
        {
            if (!process.HasExited && String.Equals(process.MainModule.FileName, App, StringComparison.OrdinalIgnoreCase))
                return true;
        }
        return false;
    }

    static void DirectoryCheck(string path)
    {
        Require(Directory.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0,
            "Expected an existing directory without redirection.");
    }

    static void CheckBackupAccess(string folder)
    {
        var acl = Directory.GetAccessControl(folder);
        Require(acl.AreAccessRulesProtected, "Backup directory must have private permissions.");
        var user = WindowsIdentity.GetCurrent().User;
        foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            var sid = (SecurityIdentifier)rule.IdentityReference;
            Require(rule.AccessControlType != AccessControlType.Allow || user.Equals(sid) ||
                sid.IsWellKnown(WellKnownSidType.LocalSystemSid), "Backup directory is shared.");
        }
    }

    // Keep the allowlist narrow. Never copy the session or Chromium storage.
    static List<string> Selected(string root)
    {
        DirectoryCheck(root);
        var files = new List<string>();
        foreach (var key in new[] { "ui-state.json", "ui-state.json.bak", "desktop-windows.json",
            "kuwo-mappings.json", "sofa.json", "local-playback.json", ".liusheng-profile-imported" })
            if (File.Exists(Path.Combine(root, key))) files.Add(key);
        foreach (var pattern in new Dictionary<string, string> {
            { "plugins", @"^(lx-[a-f0-9]{32}|catalog-[a-z0-9]+([.-][a-z0-9]+)*)\.json$" },
            { "sofa-lyrics", @"^[a-f0-9]{64}\.yrc$" },
            { "study-glosses", @"^[0-9]{1,19}\.json$" }
        })
        {
            var folder = Path.Combine(root, pattern.Key);
            if (!Directory.Exists(folder)) continue;
            DirectoryCheck(folder);
            foreach (var path in Directory.GetFiles(folder))
                if (Regex.IsMatch(Path.GetFileName(path), pattern.Value))
                    files.Add(Path.Combine(pattern.Key, Path.GetFileName(path)));
        }
        Require(files.Contains("ui-state.json"), "No existing desktop profile.");
        files.Sort(StringComparer.Ordinal);
        return files;
    }

    static string Compare(string name, bool backup)
    {
        Require(Regex.IsMatch(name, @"\A[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}\z"), "Invalid backup name.");
        Require(!Running(), "Close the player normally before copying or comparing data.");
        var parent = Path.Combine(Local, "MusiCop-LocalBackups");
        var folder = Path.Combine(parent, name);
        // The caller prepares the private backup directory and its ACL.
        DirectoryCheck(parent);
        DirectoryCheck(folder);
        CheckBackupAccess(folder);
        var saved = Path.Combine(folder, "profile");
        var files = Selected(Profile);
        if (backup)
        {
            Require(!Directory.Exists(saved), "Refusing to overwrite a backup.");
            Directory.CreateDirectory(saved);
            foreach (var rel in files)
            {
                var dest = Path.Combine(saved, rel);
                Directory.CreateDirectory(Path.GetDirectoryName(dest));
                DirectoryCheck(Path.GetDirectoryName(dest));
                using (var source = OpenPhysical(Path.Combine(Profile, rel)))
                using (var target = new FileStream(dest, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    source.CopyTo(target);
            }
        }
        var previous = Selected(saved);
        Require(!Running(), "Player reopened during verification.");
        Require(files.Count == previous.Count, "File count changed.");
        using (var sha = SHA256.Create())
        for (int i = 0; i < files.Count; ++i)
        {
            Require(files[i] == previous[i], "File list changed.");
            using (var original = OpenPhysical(Path.Combine(Profile, files[i])))
            using (var copy = OpenPhysical(Path.Combine(saved, files[i])))
                Require(BitConverter.ToString(sha.ComputeHash(original)) == BitConverter.ToString(sha.ComputeHash(copy)),
                    "Profile data changed.");
        }
        Require(!Running(), "Player reopened during verification.");
        return "matched=" + files.Count;
    }

    static string Run(string[] args)
    {
        Require(GetConsoleWindow() == IntPtr.Zero, "Unexpected console.");
        Require(!new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator),
            "Use the standard desktop session.");
        using (OpenPhysical(App)) {}
        using (OpenPhysical(Path.Combine(Profile, "ui-state.json"))) {}
        if (args.Length == 1 && args[0] == "inspect")
            return "running=" + Running() + " files=" + Selected(Profile).Count;
        if (args.Length == 2 && (args[0] == "backup" || args[0] == "verify"))
            return Compare(args[1], args[0] == "backup");
        Require(args.Length == 1 && args[0] == "start", "Unsupported desktop action.");
        Require(!Running(), "The installed player is already running.");
        var start = new ProcessStartInfo(App) {
            WorkingDirectory = Path.GetDirectoryName(App),
            UseShellExecute = false,
            CreateNoWindow = true
        };
        using (var player = Process.Start(start))
        {
            var timer = Stopwatch.StartNew();
            while (!player.HasExited && timer.ElapsedMilliseconds < 15000)
            {
                player.Refresh();
                if (player.MainWindowHandle != IntPtr.Zero && player.Responding) return "pid=" + player.Id;
                System.Threading.Thread.Sleep(100);
            }
        }
        throw new InvalidOperationException("The player did not open a responsive window.");
    }

    static void Main(string[] args)
    {
        var output = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "result.txt");
        string result;
        try { result = "OK console=False " + Run(args); }
        catch (InvalidOperationException e) { result = e.Message; }
        catch (Exception e) { result = e.GetType().Name; }
        using (var file = new StreamWriter(new FileStream(output + ".tmp", FileMode.CreateNew))) file.Write(result);
        File.Move(output + ".tmp", output);
    }
}

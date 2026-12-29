// Windows-only, no console. A single request on inherited pipes, no shell or network.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;

internal static class WallpaperHost
{
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int left, top, right, bottom; }

    // vtable order from ShObjIdl_core.h. No global wallpaper setters are exposed.
    [ComImport, Guid("B92B56A9-8B55-4E14-9A89-0199BBB6F93B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IDesktopWallpaper
    {
        void SetWallpaper([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] string file);
        void GetWallpaper([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] out string file);
        void GetMonitorDevicePathAt(uint index, [MarshalAs(UnmanagedType.LPWStr)] out string id);
        void GetMonitorDevicePathCount(out uint count);
        void GetMonitorRECT([MarshalAs(UnmanagedType.LPWStr)] string id, out Rect rect);
        void SetBackgroundColor(uint value);
        void GetBackgroundColor(out uint value);
        void SetPosition(int value);
        void GetPosition(out int value);
        void SetSlideshow(IntPtr items);
        void GetSlideshow(out IntPtr items);
        void SetSlideshowOptions(uint options, uint ms);
        void GetSlideshowOptions(out uint options, out uint ms);
        void AdvanceSlideshow(IntPtr id, int direction);
        void GetStatus(out uint status);
    }

    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    sealed class Update
    {
        public string id { get; set; }
        public string expected { get; set; }
        public string file { get; set; }
    }
    sealed class Request
    {
        public string action { get; set; }
        public Update[] updates { get; set; }
        public string[] paths { get; set; }
    }
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static string Key(string path)
    {
        using (var hash = SHA256.Create())
            return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(path.ToUpperInvariant())),0,12).Replace("-", "");
    }

    static bool Local(string file)
    {
        if (String.IsNullOrEmpty(file) || file.Length < 4 || file[1] != ':' || file[2] != '\\' ||
            file.IndexOf(':',2) != -1) return false;
        var root = new DriveInfo(Path.GetPathRoot(file));
        if (root.DriveType != DriveType.Fixed && root.DriveType != DriveType.Removable) return false;
        if (!File.Exists(file)) return false;
        for (var item = file; item != null; item = Path.GetDirectoryName(item))
            if ((File.GetAttributes(item) & (FileAttributes.ReparsePoint | FileAttributes.Offline)) != 0) return false;
        return true;
    }

    static bool FitsLibrary(string file)
    {
        if (!Local(file)) return false;
        string ext = Path.GetExtension(file).ToLowerInvariant();
        if (ext != ".jpg" && ext != ".jpeg" && ext != ".png" && ext != ".bmp") return false;
        long bytes = new FileInfo(file).Length;
        return bytes > 0 && bytes <= 64 * 1024 * 1024;
    }

    static string BlockReason(IDesktopWallpaper desktop)
    {
        int style;
        uint flags;
        desktop.GetPosition(out style);
        desktop.GetStatus(out flags);
        if ((flags & 4) != 0) return "remote";
        if ((flags & 2) != 0) return "slideshow";
        if (style == 5) return "span";
        using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\Wallpapers"))
        {
            object type = key == null ? null : key.GetValue("BackgroundType");
            if (type is int && (int)type != 0) return "dynamic";
        }
        return "";
    }

    static object Desktop(Request req)
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {}
        var type = Type.GetTypeFromCLSID(new Guid("C2CF3110-460E-4fc1-B9D0-8A1C0C9CC4BD"),true);
        var desktop = (IDesktopWallpaper)Activator.CreateInstance(type);
        try
        {
            var screens = new List<object>();
            string blocked = BlockReason(desktop);
            uint count;
            desktop.GetMonitorDevicePathCount(out count);
            for (uint i=0; i<count; ++i)
            {
                string device;
                desktop.GetMonitorDevicePathAt(i,out device);
                if (String.IsNullOrWhiteSpace(device)) continue;
                var id = Key(device);
                Rect area;
                string current;
                try
                {
                    desktop.GetMonitorRECT(device,out area);
                    desktop.GetWallpaper(device,out current);
                }
                catch (COMException) { continue; }
                if (area.right <= area.left || area.bottom <= area.top) continue;
                string outcome = "";
                bool available = false;
                try
                {
                    available = FitsLibrary(current);
                    var change = Array.Find(req.updates ?? new Update[0], v => v != null && v.id == id);
                    if (change != null)
                    {
                        if (!available || blocked.Length > 0 || !FitsLibrary(change.file)) outcome = "blocked";
                        else
                        {
                            // Compare immediately before writing. Never take over a user override.
                            desktop.GetWallpaper(device, out current);
                            if (!String.Equals(current, change.expected, StringComparison.OrdinalIgnoreCase)) outcome = "changed";
                            else
                            {
                                desktop.SetWallpaper(device, change.file);
                                desktop.GetWallpaper(device, out current);
                                outcome = String.Equals(current, change.file, StringComparison.OrdinalIgnoreCase) ? "set" : "failed";
                            }
                        }
                    }
                }
                catch (Exception) { outcome = "failed"; }
                screens.Add(new {
                    id, primary = (area.left == 0 && area.top == 0),
                    width = area.right-area.left, height = area.bottom-area.top,
                    x = area.left, y = area.top, current = current ?? "", available, outcome
                });
            }
            return new { screens, blocked };
        }
        finally { Marshal.FinalReleaseComObject(desktop); }
    }

    // Downsample inside a low priority process. Image bytes never reach renderer IPC or the index.
    const int Side = 36;
    static byte[] Sample(string file)
    {
        var sample = new byte[8 + Side * Side * 4];
        try
        {
            if (!FitsLibrary(file)) return sample;
            using (var stream = new FileStream(file,FileMode.Open,FileAccess.Read,FileShare.Read | FileShare.Delete))
            {
                var decoder = BitmapDecoder.Create(stream,BitmapCreateOptions.DelayCreation |
                    BitmapCreateOptions.IgnoreColorProfile,BitmapCacheOption.None);
                var source = decoder.Frames[0];
                int w = source.PixelWidth, h = source.PixelHeight;
                // JPEG supports native scaled decoding. Keep a lower cap for full-frame decoders.
                long maxPixels = decoder is JpegBitmapDecoder ? 100000000 : 80000000;
                if (w < 1 || h < 1 || w > 20000 || h > 20000 || (long)w*h > maxPixels) return sample;
                stream.Position = 0;
                var image = new BitmapImage();
                image.BeginInit();
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.CreateOptions = BitmapCreateOptions.IgnoreColorProfile;
                image.StreamSource = stream;
                image.DecodePixelWidth = Side;
                image.DecodePixelHeight = Side;
                image.EndInit();
                var pixels = new FormatConvertedBitmap(image, PixelFormats.Bgra32, null, 0);
                pixels.CopyPixels(sample, Side * 4, 8);
                for(int j=8;j<sample.Length;j+=4)
                {
                    var red = sample[j+2];
                    sample[j+2] = sample[j];
                    sample[j] = red;
                }
                BitConverter.GetBytes(w).CopyTo(sample,0);
                BitConverter.GetBytes(h).CopyTo(sample,4);
            }
        }
        catch (Exception) { Array.Clear(sample,0,8); }
        return sample;
    }

    [STAThread]
    static int Main()
    {
        try
        {
            Request request;
            using (var reader = new StreamReader(Console.OpenStandardInput(),new UTF8Encoding(false,true)))
                request = Json.Deserialize<Request>(reader.ReadToEnd());
            using (var output = Console.OpenStandardOutput())
            {
                if (request.action == "sample" && request.paths != null && request.paths.Length <= 64)
                {
                    Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.BelowNormal;
                    foreach (var file in request.paths)
                    {
                        var data = Sample(file);
                        output.Write(data,0,data.Length);
                    }
                }
                else if (request.action == "desktop" && (request.updates == null || request.updates.Length <= 64))
                {
                    var data = Encoding.UTF8.GetBytes(Json.Serialize(Desktop(request)));
                    output.Write(data,0,data.Length);
                }
                else return 2;
            }
            return 0;
        }
        catch (Exception) { return 1; }
    }
}

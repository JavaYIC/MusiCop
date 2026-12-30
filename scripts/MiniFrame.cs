using System;
using System.Runtime.InteropServices;

// Win32 reports the client origin and the non-client frame in physical pixels.
// Use the owning Electron process's two windows only. Never activate or restack them.
internal static partial class MiniFrame
{
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }

    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr window, ref Point point);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, int flags);
    [DllImport("user32.dll")] static extern int GetWindowRgn(IntPtr window, IntPtr region);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr window, IntPtr region, bool redraw);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int x1, int y1, int x2, int y2);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int x1, int y1, int x2, int y2, int w, int h);
    [DllImport("gdi32.dll")] static extern int CombineRgn(IntPtr to, IntPtr first, IntPtr second, int mode);
    [DllImport("gdi32.dll")] static extern bool EqualRgn(IntPtr a, IntPtr b);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int attribute, out int value, int size);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    static bool Owned(IntPtr window, uint pid)
    {
        uint owner;
        return window != IntPtr.Zero && GetWindowThreadProcessId(window, out owner) != 0 && pid == owner;
    }

    const int RegionUnion = 2;
    const int ExStyle = -20, Topmost = 8;
    const int NoZOrder = 4, NoActivate = 16;
    const int PerMonitorV2 = -4;
    const int NcRenderingEnabled = 1, NcRenderingPolicy = 2, SystemBackdropType = 38;
    const int BackdropNone = 1, NcUseWindowStyle = 0, NcDisabled = 1;
    static bool restoreFrame;

    // Window regions limit hit testing but DWM can still draw outside them.
    // Disable its outline only once the opaque window has no system backdrop.
    // With a backdrop, disabling NC rendering would expose an even wider band.
    static void SuppressOutline(IntPtr player)
    {
        int backdrop, enabled;
        if (DwmGetWindowAttribute(player, SystemBackdropType, out backdrop, sizeof(int)) != 0 ||
            backdrop != BackdropNone ||
            DwmGetWindowAttribute(player, NcRenderingEnabled, out enabled, sizeof(int)) != 0 || enabled == 0) return;
        int policy = NcDisabled;
        if (DwmSetWindowAttribute(player, NcRenderingPolicy, ref policy, sizeof(int)) == 0) restoreFrame = true;
    }

    static void Clip(IntPtr w, int x, int y, int width, int height, string side)
    {
        int diameter = (int)Math.Round(20.0 * GetDpiForWindow(w) / 96);
        IntPtr shape = CreateRoundRectRgn(x, y, x + width + 1, y + height + 1, diameter, diameter);
        if (shape == IntPtr.Zero) return;
        if (side != "free")
        {
            // Square only the edge that actually meets the strip.
            int top = side == "above" ? y : y + height / 2;
            int bottom = side == "above" ? y + height / 2 : y + height;
            IntPtr seam = CreateRectRgn(x, top, x + width, bottom);
            CombineRgn(shape, shape, seam, RegionUnion);
            DeleteObject(seam);
        }
        IntPtr old = CreateRectRgn(0, 0, 0, 0);
        bool same = GetWindowRgn(w, old) != 0 && EqualRgn(old, shape);
        DeleteObject(old);
        // On success Windows owns the region. Do not send another position change
        // for an identical region when our own redraw triggers a layout event.
        if (same || SetWindowRgn(w, shape, true) == 0) DeleteObject(shape);
    }

    static void Update(IntPtr player, IntPtr hud, string side, uint pid, int stripHeight)
    {
        if (!IsWindowVisible(player) || IsIconic(player) || (GetWindowLong(player, ExStyle) & Topmost) == 0) return;
        SuppressOutline(player);
        bool dock = side != "free" && hud != player && Owned(hud, pid) && IsWindowVisible(hud);
        Point origin = new Point();
        Rect outer, client, strip;
        if (!GetWindowRect(player, out outer) || !GetClientRect(player, out client) ||
            !ClientToScreen(player, ref origin) || client.Right <= 0 || client.Bottom <= 0) return;

        Clip(player, origin.X - outer.Left, origin.Y - outer.Top, client.Right, client.Bottom, dock ? side : "free");
        if (!dock || !GetWindowRect(hud, out strip)) return;
        int height = (int)Math.Round(stripHeight * GetDpiForWindow(player) / 96.0);
        int top = side == "above" ? origin.Y - height : origin.Y + client.Bottom;
        if (height > 0 && (strip.Left != origin.X || strip.Top != top ||
            strip.Right - strip.Left != client.Right || strip.Bottom - strip.Top != height))
            SetWindowPos(hud, IntPtr.Zero, origin.X, top, client.Right, height, NoZOrder | NoActivate);
    }

    static int Main(string[] args)
    {
        uint pid;
        long hwnd;
        int height;
        if (args.Length != 3 || !uint.TryParse(args[0], out pid) || !long.TryParse(args[1], out hwnd) ||
            !int.TryParse(args[2], out height) || height < 1 || height > 512) return 1;
        var player = new IntPtr(hwnd);
        if (SetThreadDpiAwarenessContext(new IntPtr(PerMonitorV2)) == IntPtr.Zero) return 2;
        try
        {
            string cmd;
            while ((cmd = Console.ReadLine()) != null && Owned(player, pid))
            {
                string[] parts = cmd.Split(' ');
                long other;
                if (parts.Length != 2 || !long.TryParse(parts[1], out other) ||
                    (parts[0] != "above" && parts[0] != "below" && parts[0] != "free")) break;
                Update(player, new IntPtr(other), parts[0], pid, height);
            }
        }
        finally
        {
            if (restoreFrame && Owned(player, pid))
            {
                int policy = NcUseWindowStyle;
                DwmSetWindowAttribute(player, NcRenderingPolicy, ref policy, sizeof(int));
            }
        }
        return 0;
    }
}

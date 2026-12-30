// Test only. Compile with MiniFrame.cs and select MiniFrameProbe as the entry point.
using System;
using System.Runtime.InteropServices;

internal static partial class MiniFrame
{
    [DllImport("gdi32.dll")] static extern int GetRgnBox(IntPtr region, out Rect box);
    [DllImport("gdi32.dll")] static extern bool PtInRegion(IntPtr region, int x, int y);

    internal static bool Matches(IntPtr player, IntPtr hud, string side)
    {
        Rect window, content, strip, clip;
        Point origin = new Point();
        if (!GetWindowRect(player, out window) || !GetClientRect(player, out content) ||
            !ClientToScreen(player, ref origin) || !GetWindowRect(hud, out strip)) return false;

        IntPtr region = CreateRectRgn(0, 0, 0, 0);
        try
        {
            int type = GetWindowRgn(player, region);
            if (side == "normal") return type == 0;
            if (type == 0 || GetRgnBox(region, out clip) == 0) return false;
            int x = origin.X - window.Left, y = origin.Y - window.Top;
            if (clip.Left != x || clip.Top != y || clip.Right != x + content.Right ||
                clip.Bottom != y + content.Bottom) return false;

            bool above = side == "above";
            int edge = above ? clip.Top : clip.Bottom - 1;
            return PtInRegion(region, clip.Left, edge) && PtInRegion(region, clip.Right - 1, edge) &&
                strip.Left == origin.X && strip.Right == origin.X + content.Right &&
                (above ? strip.Bottom == origin.Y : strip.Top == origin.Y + content.Bottom);
        }
        finally { DeleteObject(region); }
    }
}

internal static class MiniFrameProbe
{
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);

    static int Main(string[] args)
    {
        if (SetThreadDpiAwarenessContext(new IntPtr(-4)) == IntPtr.Zero) return 2;
        var player = new IntPtr(long.Parse(args[0]));
        var hud = new IntPtr(long.Parse(args[1]));
        for (int i = 0; i < 100; i++)
        {
            if (MiniFrame.Matches(player, hud, args[2])) return 0;
            System.Threading.Thread.Sleep(20);
        }
        return 1;
    }
}

// Test only. Compile with MiniFrame.cs and select MiniFrameProbe as the entry point.
using System;
using System.Runtime.InteropServices;

internal static partial class MiniFrame
{
    [DllImport("gdi32.dll")] static extern int GetRgnBox(IntPtr region, out Rect box);
    [DllImport("gdi32.dll")] static extern bool PtInRegion(IntPtr region, int x, int y);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr win);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr win, IntPtr dc);
    [DllImport("gdi32.dll")] static extern uint GetPixel(IntPtr dc, int x, int y);
    [DllImport("dwmapi.dll")] static extern int DwmFlush();

    static bool Near(uint color, uint expected)
    {
        if (color == 0xffffffff) return false;
        for (int shift = 0; shift <= 16; shift += 8)
            if (Math.Abs((int)((color >> shift) & 255) - (int)((expected >> shift) & 255)) > 2) return false;
        return true;
    }

    // The desktop composite can contain a visible band even when hit testing
    // reports the window underneath. Do not filter these points by their owner.
    internal static int Sample(IntPtr player, IntPtr plate, uint expected)
    {
        Rect area, under;
        Point origin = new Point();
        uint pid;
        if (GetWindowThreadProcessId(player, out pid) == 0 || !Owned(plate, pid) ||
            !GetClientRect(player, out area) || !ClientToScreen(player, ref origin) ||
            !GetWindowRect(plate, out under)) return 2;
        int left = origin.X, right = left + area.Right - 1, bottom = origin.Y + area.Bottom - 1;
        // The native shadow can darken points just beyond the invisible frame.
        // Sample the reference beyond the shadow, and test the first 5 pixels separately.
        const int reference = 72;
        if (under.Left > left - reference || under.Right <= right + reference ||
            under.Top > origin.Y || under.Bottom <= bottom + reference) return 2;
        // Put only the test plate immediately behind the isolated player.
        const int noSize = 1, noMove = 2;
        if (!SetWindowPos(plate, player, 0, 0, 0, 0, NoActivate | noSize | noMove)) return 2;
        DwmFlush();
        IntPtr dc = GetDC(IntPtr.Zero);
        int different = 0, white = 0;
        try
        {
            for (int side = 0; side < 3; ++side)
            for (int part = 1; part <= 3; ++part)
            {
                int x = side == 0 ? left : side == 1 ? right : left + area.Right * part / 4;
                int y = side == 2 ? bottom : origin.Y + area.Bottom * part / 4;
                int dx = side == 0 ? -1 : side == 1 ? 1 : 0;
                int dy = side == 2 ? 1 : 0;
                // Reject an obscured fixture, including a plate covering the player.
                if (!Near(GetPixel(dc, x + dx * reference, y + dy * reference), expected))
                {
                    Console.WriteLine("Reference surface not visible at side {0}, part {1}", side, part);
                    return 3;
                }
                if (Near(GetPixel(dc, x - dx * 3, y - dy * 3), expected))
                {
                    Console.WriteLine("Test player obscured at side {0}, part {1}", side, part);
                    return 3;
                }
                for (int offset = 1; offset <= 5; ++offset)
                {
                    uint color = GetPixel(dc, x + dx * offset, y + dy * offset);
                    if (!Near(color, expected)) different++;
                    if ((color & 255) >= 238 && ((color >> 8) & 255) >= 238 && ((color >> 16) & 255) >= 238) white++;
                }
            }
        }
        finally { ReleaseDC(IntPtr.Zero, dc); }
        Console.WriteLine("outside=45 different={0} white={1}", different, white);
        return different == 0 ? 0 : 1;
    }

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
            int backdrop, enabled;
            if (DwmGetWindowAttribute(player, SystemBackdropType, out backdrop, sizeof(int)) == 0 &&
                (backdrop != BackdropNone || DwmGetWindowAttribute(player, NcRenderingEnabled, out enabled, sizeof(int)) != 0 ||
                 (enabled != 0) != (side == "normal"))) return false;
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
        if (args[2] == "pixels") return MiniFrame.Sample(player, hud, uint.Parse(args[3]));
        for (int i = 0; i < 100; i++)
        {
            if (MiniFrame.Matches(player, hud, args[2])) return 0;
            System.Threading.Thread.Sleep(20);
        }
        return 1;
    }
}

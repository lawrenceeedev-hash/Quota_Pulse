using System.Drawing;
using System.Drawing.Imaging;

namespace QuotaPulse.Desktop;

internal static class TrayIconGenerator
{
    /// <summary>
    /// Programmatically generates the 32x32 QuotaPulse dark badge with emerald quota arc
    /// (pixel-identical to the v1 Electron icon, requiring zero external image assets).
    /// </summary>
    public static Icon CreateAppIcon()
    {
        const int size = 32;
        using var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        const double cx = (size - 1) / 2.0;
        const double cy = (size - 1) / 2.0;

        for (int y = 0; y < size; y++)
        {
            for (int x = 0; x < size; x++)
            {
                double dx = x - cx;
                double dy = y - cy;
                double r = Math.Sqrt(dx * dx + dy * dy);

                if (r <= 14.5)
                {
                    int red = 20;
                    int green = 24;
                    int blue = 32;

                    if (r > 13.3)
                    {
                        red = 46;
                        green = 56;
                        blue = 72;
                    }
                    else if (r >= 8.2 && r <= 12.0)
                    {
                        double angle = Math.Atan2(dy, dx);
                        bool isActive = angle > -Math.PI * 0.75 && angle < Math.PI * 0.85;
                        if (isActive)
                        {
                            red = 52;
                            green = 211;
                            blue = 153;
                        }
                        else
                        {
                            red = 51;
                            green = 65;
                            blue = 85;
                        }
                    }
                    else if (r <= 3.6)
                    {
                        red = 56;
                        green = 189;
                        blue = 248;
                    }

                    bmp.SetPixel(x, y, Color.FromArgb(255, red, green, blue));
                }
                else
                {
                    bmp.SetPixel(x, y, Color.FromArgb(0, 0, 0, 0));
                }
            }
        }

        IntPtr hIcon = bmp.GetHicon();
        try
        {
            using var temp = Icon.FromHandle(hIcon);
            return (Icon)temp.Clone();
        }
        finally
        {
            Win32Interop.DestroyIcon(hIcon);
        }
    }
}

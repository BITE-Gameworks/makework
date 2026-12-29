namespace App;

interface IDrawable
{
    int Width();
}

class Icon : IDrawable
{
}

static class Gaps
{
    static int Run(Icon icon)
    {
        icon.Reset(2);
        return Missing(3, 1.5);
    }
}

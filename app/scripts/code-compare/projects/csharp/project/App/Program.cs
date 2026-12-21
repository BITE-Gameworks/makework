using Lib;
using NotHere;

namespace App;

public static class Program
{
    public static int Main()
    {
        var counter = new Counter(1);
        counter.Increment();
        var square = new Square(4);
        int total = Shapes.Area(square);
        string text = Util.Greet("ada");
        int wrong = "no";
        return total + counter.Value + text.Length + wrong;
    }
}

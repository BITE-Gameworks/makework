namespace App;

public static class Util
{
    public static string Greet(string name) => $"Hello, {name}";
}

public class Counter(int value)
{
    public int Value { get; private set; } = value;

    public int Increment() => ++Value;
}

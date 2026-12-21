namespace Lib;

public record Square(int Side);

public static class Shapes
{
    public static int Area(Square square) => square.Side * square.Side;
}

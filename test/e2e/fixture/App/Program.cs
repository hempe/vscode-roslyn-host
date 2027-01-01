namespace App;

public static class Program
{
    public static int Main(string[] args)
    {
        var greeting = Greeter.Greet("world");
        System.Console.WriteLine(greeting); // BREAKPOINT
        var count = 0;
        for (var i = 0; i < 3; i++)
        {
            count += i; // HIT
        }
        return 0;
    }
}

public static class Greeter
{
    public static string Greet(string name) => "Hello, " + name;
}

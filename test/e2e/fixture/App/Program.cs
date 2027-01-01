namespace App;

public static class Program
{
    public static int Main(string[] args)
    {
        var greeting = Greeter.Greet("world");
        System.Console.WriteLine(greeting); // BREAKPOINT
        return 0;
    }
}

public static class Greeter
{
    public static string Greet(string name) => "Hello, " + name;
}

namespace Multi;

public static class Shared
{
#if NET8_0
    // An error only when the file is read for net8.0 (the project context check).
    public static int Broken => "text";
#endif
    public static string Framework => "any";
}

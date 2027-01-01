// Ours. The web app test/dap/debuggers.dap.ts debugs: a Razor Page (Pages/Index.cshtml) and a Razor
// component rendered on the server (Components/Hello.razor), each reached by one GET request.
using Microsoft.AspNetCore.Http.HttpResults;
using Web.Components;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddRazorPages();
builder.Services.AddRazorComponents();
var app = builder.Build();
app.MapRazorPages();
app.MapGet("/hello", () => new RazorComponentResult<Hello>());
app.Lifetime.ApplicationStarted.Register(() => Console.WriteLine("WEB-READY"));
app.Run();

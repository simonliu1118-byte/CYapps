using System.Net;
using System.Net.WebSockets;
using System.Threading.Channels;

namespace CYInvoice.Core.Cloud;

public static class CloudAllowanceNotifications
{
    private static readonly HttpMessageInvoker Transport = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false
    });

    public static async Task ListenAsync(Uri endpoint, string deviceToken,
        Func<CancellationToken, Task> refresh, Action<bool> setLive, CancellationToken cancellationToken)
    {
        var retry = TimeSpan.FromSeconds(2);
        while (!cancellationToken.IsCancellationRequested)
        {
            using var socket = new ClientWebSocket();
            socket.Options.SetRequestHeader("Authorization", "Bearer " + deviceToken);
            socket.Options.CollectHttpResponseDetails = true;
            socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(30);
            socket.Options.KeepAliveTimeout = TimeSpan.FromSeconds(15);
            using var session = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            try
            {
                using (var connect = CancellationTokenSource.CreateLinkedTokenSource(session.Token))
                {
                    connect.CancelAfter(TimeSpan.FromSeconds(8));
                    await socket.ConnectAsync(endpoint, Transport, connect.Token).ConfigureAwait(false);
                }
                retry = TimeSpan.FromSeconds(2);
                var signals = Channel.CreateBounded<bool>(new BoundedChannelOptions(1)
                {
                    SingleReader = true,
                    SingleWriter = true,
                    FullMode = BoundedChannelFullMode.DropOldest
                });
                signals.Writer.TryWrite(true); // Catch up after the socket is listening.
                var receiver = ReceiveAsync(socket, signals.Writer, session.Token);
                try
                {
                    await foreach (var signal in signals.Reader.ReadAllAsync(session.Token).ConfigureAwait(false))
                    {
                        await Task.Delay(200, session.Token).ConfigureAwait(false);
                        while (signals.Reader.TryRead(out _)) { }
                        await refresh(session.Token).ConfigureAwait(false);
                        if (!session.IsCancellationRequested) setLive(true);
                    }
                }
                finally
                {
                    setLive(false);
                    session.Cancel();
                    await receiver.ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { return; }
            catch (Exception error) when (error is WebSocketException or HttpRequestException or
                InvalidDataException or OperationCanceledException or InvalidOperationException)
            {
                if (socket.HttpStatusCode is HttpStatusCode.NotFound or HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
                    retry = TimeSpan.FromMinutes(2);
            }
            await Task.Delay(retry, cancellationToken).ConfigureAwait(false);
            retry = TimeSpan.FromSeconds(Math.Min(retry.TotalSeconds * 2, 120));
        }
    }

    private static async Task ReceiveAsync(ClientWebSocket socket, ChannelWriter<bool> signals, CancellationToken cancellationToken)
    {
        var buffer = new byte[128];
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                var result = await socket.ReceiveAsync(buffer.AsMemory(), cancellationToken).ConfigureAwait(false);
                if (result.MessageType == WebSocketMessageType.Close) return;
                if (!result.EndOfMessage || result.MessageType != WebSocketMessageType.Text ||
                    !buffer.AsSpan(0, result.Count).SequenceEqual("allowances-changed"u8))
                    return;
                signals.TryWrite(true);
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { }
        catch (WebSocketException) { }
        finally { signals.TryComplete(); }
    }
}

package local.codex.anywhere;

/** Standalone JVM coverage for link rendering and destination validation. */
public final class MessageLinksTest {
    public static void main(String[] args) {
        String apk = "https://downloads.example:8443/CodexAnywhere.apk?release=0.6.8";
        MessageLinks.Rendered links = MessageLinks.render("[下载 APK](" + apk + ") 或复制 " + apk + "。");
        same("下载 APK 或复制 " + apk + "。", links.text);
        same(2, links.links.size());
        span(links, 0, "下载 APK", apk);
        span(links, 1, apk, apk);

        MessageLinks.Rendered delimited = MessageLinks.render(
                "读取 (https://docs.example/Page_(v2)), 然后 [页面](<HTTPS://docs.example/目录>)");
        same(2, delimited.links.size());
        span(delimited, 0, "https://docs.example/Page_(v2)", "https://docs.example/Page_(v2)");
        span(delimited, 1, "页面", "https://docs.example/%E7%9B%AE%E5%BD%95");

        String inert = "[文件](file:///tmp/file) [应用](intent://example) [相对](../test) "
                + "[命令](javascript:alert('https://evil.example')) "
                + "[本机](</D:/a.apk>) ![图片](https://images.example/file) "
                + "[凭据](https://user@docs.example/) \\[转义](https://docs.example/) "
                + "`curl https://docs.example/`\n```\nhttps://docs.example/\n```";
        MessageLinks.Rendered untouched = MessageLinks.render(inert);
        same(inert, untouched.text);
        same(0, untouched.links.size());
        same(0, MessageLinks.render("https:///missing-host http://localhost:65536/path").links.size());

        MessageLinks.Rendered ipv6 = MessageLinks.render("<http://[::1]:8080/index>");
        same(1, ipv6.links.size());
        span(ipv6, 0, "http://[::1]:8080/index", "http://[::1]:8080/index");
        System.out.println("MessageLinksTest passed");
    }

    private static void span(MessageLinks.Rendered view, int index, String label, String url) {
        MessageLinks.Link link = view.links.get(index);
        same(label, view.text.substring(link.start, link.end));
        same(url, link.url);
    }

    private static void same(Object expected, Object actual) {
        if (!expected.equals(actual)) throw new AssertionError("Expected " + expected + ", got " + actual);
    }
}

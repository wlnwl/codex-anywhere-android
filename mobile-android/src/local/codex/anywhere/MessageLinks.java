package local.codex.anywhere;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Renders web links without changing the authoritative conversation text. */
final class MessageLinks {
    private static final Pattern CANDIDATE = Pattern.compile("`+|!?\\[|https?://", Pattern.CASE_INSENSITIVE);

    static final class Link {
        final int start, end;
        final String url;

        Link(int start, int end, String url) {
            this.start = start;
            this.end = end;
            this.url = url;
        }
    }

    static final class Rendered {
        final String text;
        final List<Link> links;

        Rendered(String text, List<Link> links) {
            this.text = text;
            this.links = links;
        }
    }

    static Rendered render(String source) {
        StringBuilder text = new StringBuilder(source.length());
        List<Link> links = new ArrayList<>();
        Matcher candidate = CANDIDATE.matcher(source);
        int copied = 0;
        while (candidate.find(copied)) {
            int start = candidate.start();
            int end = candidate.end();
            char marker = source.charAt(start);
            String label = null;
            String url = null;
            if (marker == '`') {
                String opening = candidate.group();
                int closing = source.indexOf(opening, end);
                if (closing >= 0) end = closing + opening.length();
                else if (opening.length() >= 3) end = source.length();
            } else if (marker == '[' || marker == '!') {
                int labelEnd = labelEnd(source, end);
                if (labelEnd >= 0) {
                    int addressStart = labelEnd + 2;
                    int addressEnd = markdownAddressEnd(source, addressStart);
                    if (addressEnd >= 0) {
                        String address = source.substring(addressStart, addressEnd);
                        if (address.length() > 2 && address.startsWith("<") && address.endsWith(">")) {
                            address = address.substring(1, address.length() - 1);
                        }
                        if (marker == '[' && !escaped(source, start)) {
                            label = source.substring(end, labelEnd);
                            if (!label.trim().isEmpty()) url = webUrl(address);
                        }
                        end = addressEnd + 1;
                    }
                }
            } else if (rawBoundary(source, start)) {
                end = Math.max(end, rawAddressEnd(source, end));
                label = source.substring(start, end);
                url = webUrl(label);
            }
            text.append(source, copied, start);
            if (url == null) text.append(source, start, end);
            else {
                int offset = text.length();
                text.append(label);
                links.add(new Link(offset, text.length(), url));
            }
            copied = end;
        }
        text.append(source, copied, source.length());
        return new Rendered(text.toString(), links);
    }

    static String webUrl(String address) {
        try {
            URI uri = new URI(address);
            String scheme = uri.getScheme();
            if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))
                    || uri.getHost() == null || uri.getRawUserInfo() != null
                    || uri.getPort() == 0 || uri.getPort() > 65_535) return null;
            return scheme.toLowerCase(Locale.ROOT) + uri.toASCIIString().substring(scheme.length());
        } catch (URISyntaxException error) {
            return null;
        }
    }

    private static boolean escaped(String source, int at) {
        int start = at;
        while (start > 0 && source.charAt(start - 1) == '\\') start--;
        return (at - start) % 2 != 0;
    }

    private static int labelEnd(String source, int at) {
        for (int i = at; i < source.length(); i++) {
            char c = source.charAt(i);
            if (c == '[' || c == '\n' || c == '\r') return -1;
            if (c == ']') return i + 1 < source.length() && source.charAt(i + 1) == '(' ? i : -1;
        }
        return -1;
    }

    private static int markdownAddressEnd(String source, int at) {
        int parens = 0;
        for (int i = at; i < source.length(); i++) {
            char c = source.charAt(i);
            if (Character.isWhitespace(c) || Character.isISOControl(c)) return -1;
            if (c == '(') parens++;
            if (c == ')') {
                if (parens == 0) return i;
                parens--;
            }
        }
        return -1;
    }

    private static boolean rawBoundary(String source, int at) {
        if (at == 0) return true;
        char before = source.charAt(at - 1);
        return Character.isWhitespace(before) || "(<[{\"'：，。；！？、【《".indexOf(before) >= 0;
    }

    private static int rawAddressEnd(String source, int at) {
        int end = at;
        int parens = 0, brackets = 0;
        while (end < source.length()) {
            char c = source.charAt(end);
            if (Character.isWhitespace(c) || Character.isISOControl(c)
                    || "<>\"'`{}\\，。；：！？、）】》".indexOf(c) >= 0) break;
            if (c == '(') parens++;
            if (c == ')') {
                if (parens == 0) break;
                parens--;
            }
            if (c == '[') brackets++;
            if (c == ']') {
                if (brackets == 0) break;
                brackets--;
            }
            end++;
        }
        while (end > at && ".,!?:;".indexOf(source.charAt(end - 1)) >= 0) end--;
        return end;
    }
}

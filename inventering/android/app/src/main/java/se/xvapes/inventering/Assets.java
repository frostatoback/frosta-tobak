package se.xvapes.inventering;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/** Answers the page's own requests: files from the app, and /shop/wp-json/ straight from the shop's product API. */
final class Assets {
    private static final String SHOP = "https://vapespecialisten.se";
    private final Context context;

    Assets(Context context) {
        this.context = context;
    }

    WebResourceResponse answer(WebResourceRequest r) {
        Uri u = r.getUrl();
        String path = u.getPath() == null ? "/" : u.getPath();
        if (path.startsWith("/shop/wp-json/")) return "GET".equals(r.getMethod()) ? shop(r) : empty(405, "Method Not Allowed", null);
        if (path.equals("/")) path = "/index.html";
        try {
            InputStream in = context.getAssets().open("www" + path);
            return new WebResourceResponse(mime(path), text(path) ? "utf-8" : null, 200, "OK", Collections.singletonMap("Cache-Control", "no-cache"), in);
        } catch (IOException e) {
            return empty(404, "Not Found", null);
        }
    }

    private WebResourceResponse shop(WebResourceRequest r) {
        try {
            String q = r.getUrl().getEncodedQuery();
            URL url = new URL(SHOP + r.getUrl().getEncodedPath().substring("/shop".length()) + (q == null ? "" : "?" + q));
            HttpURLConnection c = (HttpURLConnection) url.openConnection();
            c.setConnectTimeout(20_000);
            c.setReadTimeout(25_000);
            // Never follow a redirect: the key must not be sent to another address.
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("Accept", "application/json");
            for (Map.Entry<String, String> h : r.getRequestHeaders().entrySet()) {
                if (h.getKey().equalsIgnoreCase("Authorization")) c.setRequestProperty("Authorization", h.getValue());
            }
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) return empty(502, "Bad Gateway", null);
            Map<String, String> out = new HashMap<>();
            out.put("Cache-Control", "no-store");
            for (String k : new String[]{"X-WP-Total", "X-WP-TotalPages"}) if (c.getHeaderField(k) != null) out.put(k, c.getHeaderField(k));
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            return new WebResourceResponse("application/json", "utf-8", code, code >= 400 ? "Error" : "OK", out, in == null ? none() : in);
        } catch (IOException | RuntimeException e) {
            // Also an odd answer that Android refuses to pass on. The page reports it as no contact.
            return empty(504, "Offline", "x-xv-offline");
        }
    }

    private static InputStream none() {
        return new ByteArrayInputStream(new byte[0]);
    }

    private static WebResourceResponse empty(int code, String reason, String flag) {
        return new WebResourceResponse("text/plain", "utf-8", code, reason, flag == null ? Collections.emptyMap() : Collections.singletonMap(flag, "1"), none());
    }

    private static boolean text(String p) {
        return p.endsWith(".html") || p.endsWith(".js") || p.endsWith(".css") || p.endsWith(".json") || p.endsWith(".svg") || p.endsWith(".txt");
    }

    private static String mime(String p) {
        switch (p.substring(p.lastIndexOf('.') + 1)) {
            case "html": return "text/html";
            case "js": return "text/javascript";
            case "css": return "text/css";
            case "json": return "application/json";
            case "svg": return "image/svg+xml";
            case "png": return "image/png";
            case "wasm": return "application/wasm";
            case "woff2": return "font/woff2";
            case "ttf": return "font/ttf";
            default: return "application/octet-stream";
        }
    }
}

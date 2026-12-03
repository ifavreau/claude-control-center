/*
 * Claude Control Center para Android (pantallas de carro, tablets).
 * © 2026 Ivan Favreau · BuroFavro — Licencia MIT (ver LICENSE)
 *
 * Abre la página de Control Center de tu Mac a pantalla completa.
 * - La primera vez busca tu Mac solo en la red (puerto 7777) o le escribes la dirección.
 * - Si el Mac cambia de dirección o se pierde la conexión, lo vuelve a buscar.
 * - Mantiene la pantalla encendida.
 * - Botón «atrás»: cambiar de Mac, recargar o salir.
 */
package com.burofavro.controlcenter;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorCompletionService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public class MainActivity extends Activity {
    static final String VERSION = "1.0";
    static final int PORT = 7777;
    static final String MARK = "Control Center";   // la página del Mac lo lleva en el <title>
    static final long WATCH_MS = 15000;

    final Handler ui = new Handler(Looper.getMainLooper());
    final ExecutorService bg = Executors.newCachedThreadPool();
    SharedPreferences prefs;

    WebView web;
    ScrollView panel;
    TextView status;
    EditText input;
    Button btnConnect, btnSearch, btnClose;

    String host = "";          // "192.168.1.20:7777"
    boolean loadFailed;
    boolean pageLoaded;
    volatile boolean scanning;
    volatile boolean checking;
    int misses;

    // ---------------------------------------------------------------- ciclo de vida

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        prefs = getSharedPreferences("cc", MODE_PRIVATE);
        host = prefs.getString("host", "");

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0E1116);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0E1116);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);                  // el PIN se guarda en localStorage
        s.setMediaPlaybackRequiresUserGesture(false);  // para que suenen los avisos
        s.setTextZoom(100);                            // ignora el tamaño de letra del sistema
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setUserAgentString(s.getUserAgentString() + " ControlCenterApp/" + VERSION);
        web.setWebViewClient(new Client());
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));

        panel = buildPanel();
        root.addView(panel, new FrameLayout.LayoutParams(-1, -1));
        setContentView(root);
        immersive();

        if (host.length() == 0) {
            showPanel("Busco tu Mac en esta red…");
            scan();
        } else {
            showPanel("Conectando con tu Mac (" + host + ")…");
            load();
        }
        ui.postDelayed(watch, WATCH_MS);
    }

    @Override
    protected void onDestroy() {
        ui.removeCallbacksAndMessages(null);
        bg.shutdownNow();
        if (web != null) web.destroy();
        super.onDestroy();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) immersive();
    }

    @SuppressWarnings("deprecation")
    void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
    }

    // Botón «atrás»: menú corto en vez de cerrar la app sin querer.
    @Override
    public void onBackPressed() {
        String[] items = {"Cambiar o buscar el Mac", "Recargar", "Salir"};
        new AlertDialog.Builder(this)
                .setTitle("Control Center")
                .setItems(items, new DialogInterface.OnClickListener() {
                    public void onClick(DialogInterface d, int which) {
                        if (which == 0) showPanel("Escribe la dirección de tu Mac o toca Buscar.");
                        else if (which == 1) load();
                        else finish();
                    }
                })
                .setNegativeButton("Cancelar", null)
                .show();
    }

    // ---------------------------------------------------------------- pantalla de conexión

    ScrollView buildPanel() {
        ScrollView sv = new ScrollView(this);
        sv.setFillViewport(true);
        sv.setBackgroundColor(0xFF0E1116);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(Gravity.CENTER);
        col.setPadding(dp(20), dp(12), dp(20), dp(12));
        sv.addView(col, new ViewGroup.LayoutParams(-1, -1));

        TextView title = new TextView(this);
        title.setText("CONTROL CENTER · CLAUDE");
        title.setTextColor(0xFFFFFFFF);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLetterSpacing(0.08f);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        title.setGravity(Gravity.CENTER);
        col.addView(title);

        status = new TextView(this);
        status.setTextColor(0xFFB8C0CC);
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0, dp(8), 0, dp(12));
        col.addView(status, new LinearLayout.LayoutParams(-1, -2));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        col.addView(row, new LinearLayout.LayoutParams(-2, -2));

        input = new EditText(this);
        input.setHint("ej. 192.168.1.20");
        input.setSingleLine(true);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setImeOptions(EditorInfo.IME_ACTION_GO | EditorInfo.IME_FLAG_NO_EXTRACT_UI | EditorInfo.IME_FLAG_NO_FULLSCREEN);
        input.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20);
        input.setTextColor(0xFFFFFFFF);
        input.setHintTextColor(0xFF6B7280);
        input.setOnEditorActionListener(new TextView.OnEditorActionListener() {
            public boolean onEditorAction(TextView v, int id, KeyEvent e) {
                connectTyped();
                return true;
            }
        });
        row.addView(input, new LinearLayout.LayoutParams(dp(260), -2));

        btnConnect = button("Conectar", 0xFF2563EB);
        btnConnect.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { connectTyped(); }
        });
        row.addView(btnConnect, buttonParams());

        btnSearch = button("Buscar Mac", 0xFF374151);
        btnSearch.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { scan(); }
        });
        row.addView(btnSearch, buttonParams());

        btnClose = button("Cerrar", 0xFF374151);
        btnClose.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { panel.setVisibility(View.GONE); immersive(); }
        });
        row.addView(btnClose, buttonParams());

        TextView credit = new TextView(this);
        credit.setText("© 2026 Ivan Favreau · BuroFavro");
        credit.setTextColor(0xFF4B5563);
        credit.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        credit.setGravity(Gravity.CENTER);
        credit.setPadding(0, dp(14), 0, 0);
        col.addView(credit);
        return sv;
    }

    Button button(String text, int color) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextColor(0xFFFFFFFF);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable bgd = new GradientDrawable();
        bgd.setColor(color);
        bgd.setCornerRadius(dp(8));
        b.setBackground(bgd);
        b.setPadding(dp(18), 0, dp(18), 0);
        return b;
    }

    LinearLayout.LayoutParams buttonParams() {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-2, dp(50));
        p.leftMargin = dp(10);
        return p;
    }

    int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    void showPanel(String msg) {
        status.setText(msg);
        if (input.getText().length() == 0 && host.length() > 0) input.setText(shortHost(host));
        btnSearch.setEnabled(!scanning);
        btnSearch.setText(scanning ? "Buscando…" : "Buscar Mac");
        btnClose.setVisibility(pageLoaded && !loadFailed ? View.VISIBLE : View.GONE);
        panel.setVisibility(View.VISIBLE);
    }

    static String shortHost(String h) {
        return h.endsWith(":" + PORT) ? h.substring(0, h.length() - (":" + PORT).length()) : h;
    }

    static String normalize(String raw) {
        String h = raw.trim();
        if (h.startsWith("http://")) h = h.substring(7);
        if (h.startsWith("https://")) h = h.substring(8);
        int slash = h.indexOf('/');
        if (slash >= 0) h = h.substring(0, slash);
        if (h.length() == 0) return "";
        if (h.indexOf(':') < 0) h = h + ":" + PORT;
        return h;
    }

    void connectTyped() {
        final String h = normalize(input.getText().toString());
        if (h.length() == 0) { showPanel("Escribe la dirección de tu Mac o toca Buscar."); return; }
        showPanel("Probando " + h + "…");
        bg.execute(new Runnable() {
            public void run() {
                final boolean ok = probe(h, 2500);
                ui.post(new Runnable() {
                    public void run() {
                        if (ok) { save(h); load(); }
                        else showPanel("En " + h + " no responde Control Center. Revisa la dirección (te la da install.sh en el Mac) o toca Buscar.");
                    }
                });
            }
        });
    }

    void save(String h) {
        host = h;
        prefs.edit().putString("host", h).apply();
        input.setText(shortHost(h));
    }

    void load() {
        if (host.length() == 0) { showPanel("Escribe la dirección de tu Mac o toca Buscar."); return; }
        loadFailed = false;
        web.loadUrl("http://" + host + "/");
    }

    // ---------------------------------------------------------------- WebView

    class Client extends WebViewClient {
        @Override
        public void onPageStarted(WebView v, String url, Bitmap icon) {
            if (url != null && url.startsWith("http")) loadFailed = false;
        }

        @Override
        public void onPageFinished(WebView v, String url) {
            if (url == null || !url.startsWith("http") || loadFailed) return;
            pageLoaded = true;
            misses = 0;
            panel.setVisibility(View.GONE);
            immersive();
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onReceivedError(WebView v, int code, String desc, String url) {
            mainFrameFailed();
        }

        @Override
        public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
            if (r.isForMainFrame()) mainFrameFailed();
        }

        @SuppressWarnings("deprecation")
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, String url) {
            return openOutside(url);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return openOutside(r.getUrl().toString());
        }
    }

    void mainFrameFailed() {
        loadFailed = true;
        pageLoaded = false;
        web.loadUrl("about:blank");
        showPanel("No encuentro Control Center en " + host + ". Reintento solo; si tu Mac cambió de dirección, lo busco.");
    }

    // Enlaces a otros sitios se abren en el navegador del aparato.
    boolean openOutside(String url) {
        if (url.startsWith("http://" + host + "/") || url.equals("http://" + host)) return false;
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) { }
        return true;
    }

    // ---------------------------------------------------------------- vigilancia y búsqueda

    // Cada 15 s revisa que el Mac siga respondiendo; si no, lo busca en la red.
    final Runnable watch = new Runnable() {
        public void run() {
            ui.postDelayed(this, WATCH_MS);
            if (scanning || checking || host.length() == 0) return;
            checking = true;
            final String h = host;
            bg.execute(new Runnable() {
                public void run() {
                    final boolean ok = probe(h, 2500);
                    ui.post(new Runnable() {
                        public void run() {
                            checking = false;
                            if (!h.equals(host)) return;
                            if (ok) {
                                misses = 0;
                                if (!pageLoaded || loadFailed) load();
                                return;
                            }
                            misses++;
                            if (misses == 2 || misses % 8 == 0) {
                                showPanel("Perdí la conexión con tu Mac (" + h + "). Lo busco en la red…");
                                scan();
                            }
                        }
                    });
                }
            });
        }
    };

    void scan() {
        if (scanning) return;
        scanning = true;
        showPanel(panel.getVisibility() == View.VISIBLE && status.getText().length() > 0
                ? status.getText().toString() : "Busco tu Mac en esta red…");
        bg.execute(new Runnable() {
            public void run() {
                final String found = findMac();
                ui.post(new Runnable() {
                    public void run() {
                        scanning = false;
                        if (found != null) {
                            save(found);
                            showPanel("Encontré tu Mac en " + found + ". Conectando…");
                            load();
                        } else {
                            showPanel("No encontré tu Mac en esta red. Revisa que esté prendido, conectado al mismo Wi-Fi y con Control Center instalado; o escribe su dirección.");
                        }
                    }
                });
            }
        });
    }

    // Prueba la dirección guardada y luego todas las de tu red (x.x.x.1 a x.x.x.254).
    String findMac() {
        Set<String> candidates = new LinkedHashSet<String>();
        if (host.length() > 0) candidates.add(host);
        Set<String> mine = new LinkedHashSet<String>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || !a.isSiteLocalAddress()) continue;
                    String ip = a.getHostAddress();
                    mine.add(ip);
                    String prefix = ip.substring(0, ip.lastIndexOf('.') + 1);
                    for (int i = 1; i < 255; i++) candidates.add(prefix + i + ":" + PORT);
                }
            }
        } catch (Exception ignored) { }
        for (String ip : mine) candidates.remove(ip + ":" + PORT);
        if (candidates.isEmpty()) return null;

        ExecutorService pool = Executors.newFixedThreadPool(48);
        ExecutorCompletionService<String> done = new ExecutorCompletionService<String>(pool);
        List<String> list = new ArrayList<String>(candidates);
        for (final String c : list) {
            done.submit(new java.util.concurrent.Callable<String>() {
                public String call() { return probe(c, 700) ? c : null; }
            });
        }
        String found = null;
        try {
            for (int i = 0; i < list.size() && found == null; i++) {
                found = done.take().get();
            }
        } catch (Exception ignored) {
        } finally {
            pool.shutdownNow();
            try { pool.awaitTermination(1, TimeUnit.SECONDS); } catch (InterruptedException ignored) { }
        }
        return found;
    }

    // ¿En esta dirección responde Control Center? (la página de inicio no pide PIN)
    static boolean probe(String hostPort, int connectMs) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL("http://" + hostPort + "/").openConnection();
            c.setConnectTimeout(connectMs);
            c.setReadTimeout(3000);
            c.setUseCaches(false);
            if (c.getResponseCode() != 200) return false;
            InputStream in = c.getInputStream();
            byte[] buf = new byte[4096];
            int n = 0, r;
            while (n < buf.length && (r = in.read(buf, n, buf.length - n)) > 0) n += r;
            in.close();
            return new String(buf, 0, n, "UTF-8").contains(MARK);
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }
}

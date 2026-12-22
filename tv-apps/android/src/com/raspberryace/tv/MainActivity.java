package com.raspberryace.tv;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Full-screen web view with the TV page. The remote is handled by the page. */
public class MainActivity extends Activity {
  private static final String LAUNCHER = "file:///android_asset/index.html";
  private WebView web;

  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    web = new WebView(this);
    web.setBackgroundColor(Color.BLACK);
    WebSettings settings = web.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setUseWideViewPort(true);
    settings.setMediaPlaybackRequiresUserGesture(false);
    web.addJavascriptInterface(new Object() {
      @JavascriptInterface
      public void exit() {
        runOnUiThread(new Runnable() {
          @Override
          public void run() { finish(); }
        });
      }
    }, "TvApp");
    web.setWebViewClient(new WebViewClient() {
      @Override
      public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
        // The Raspberry does not answer: the launcher waits for it.
        if (request.isForMainFrame()) view.loadUrl(LAUNCHER);
      }
    });
    setContentView(web);
    web.loadUrl(LAUNCHER);
  }

  @Override
  public boolean dispatchKeyEvent(KeyEvent event) {
    int code = pageKey(event.getKeyCode());
    if (code == 0) return super.dispatchKeyEvent(event);
    if (event.getAction() == KeyEvent.ACTION_DOWN) {
      if (code == 461 && !String.valueOf(web.getUrl()).startsWith("http")) finish();
      else web.evaluateJavascript("window.tvKey && tvKey(" + code + ")", null);
    }
    return true;
  }

  /** Android key to the codes of webplayer/tv/tv.js. */
  private static int pageKey(int key) {
    if (key >= KeyEvent.KEYCODE_0 && key <= KeyEvent.KEYCODE_9) return 48 + key - KeyEvent.KEYCODE_0;
    if (key >= KeyEvent.KEYCODE_NUMPAD_0 && key <= KeyEvent.KEYCODE_NUMPAD_9) return 48 + key - KeyEvent.KEYCODE_NUMPAD_0;
    switch (key) {
      case KeyEvent.KEYCODE_DPAD_CENTER:
      case KeyEvent.KEYCODE_ENTER:
      case KeyEvent.KEYCODE_NUMPAD_ENTER:
      case KeyEvent.KEYCODE_BUTTON_A: return 13;
      case KeyEvent.KEYCODE_DPAD_LEFT: return 37;
      case KeyEvent.KEYCODE_DPAD_UP: return 38;
      case KeyEvent.KEYCODE_DPAD_RIGHT: return 39;
      case KeyEvent.KEYCODE_DPAD_DOWN: return 40;
      case KeyEvent.KEYCODE_CHANNEL_UP: return 33;
      case KeyEvent.KEYCODE_CHANNEL_DOWN: return 34;
      case KeyEvent.KEYCODE_BACK: return 461;
      case KeyEvent.KEYCODE_MEDIA_PLAY:
      case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: return 415;
      case KeyEvent.KEYCODE_MEDIA_REWIND: return 412;
      case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: return 417;
      default: return 0;
    }
  }

  @Override
  protected void onPause() {
    super.onPause();
    web.onPause(); // the page sees itself hidden and frees the channel
  }

  @Override
  protected void onResume() {
    super.onResume();
    web.onResume();
  }

  @Override
  protected void onDestroy() {
    web.destroy();
    super.onDestroy();
  }
}

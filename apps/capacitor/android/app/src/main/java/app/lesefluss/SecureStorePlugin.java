package app.lesefluss;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Small secrets (connection keys and passwords) encrypted with AES-GCM under a
 * key that never leaves the Android Keystore. A file copied to another device
 * cannot be read there: it reads as absent, and the connection as "not
 * connected here".
 */
@CapacitorPlugin(name = "SecureStore")
public class SecureStorePlugin extends Plugin {

    private static final String TAG = "SecureStore";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "lesefluss.secure-store.v1";
    private static final String TRANSFORMATION = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;
    private static final int TAG_BITS = 128;
    private static final int MAX_VALUE_CHARS = 16 * 1024;
    private static final Pattern KEY_PATTERN = Pattern.compile("^[a-z0-9:_-]{1,64}$");

    @PluginMethod
    public void set(PluginCall call) {
        String key = call.getString("key");
        String value = call.getString("value");
        if (!validKey(key) || value == null || value.length() > MAX_VALUE_CHARS) {
            call.reject("Invalid entry", "INVALID");
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance(TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, secretKey());
            byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] iv = cipher.getIV();
            File target = fileFor(key);
            File tmp = new File(target.getParentFile(), target.getName() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(ByteBuffer.allocate(iv.length + sealed.length).put(iv).put(sealed).array());
                out.getFD().sync();
            }
            if (!tmp.renameTo(target)) throw new IllegalStateException("rename failed");
            call.resolve();
        } catch (Exception e) {
            Log.w(TAG, "set failed: " + e.getClass().getSimpleName());
            call.reject("Could not store the entry", "STORE_FAILED");
        }
    }

    @PluginMethod
    public void get(PluginCall call) {
        String key = call.getString("key");
        if (!validKey(key)) {
            call.reject("Invalid key", "INVALID");
            return;
        }
        JSObject result = new JSObject();
        result.put("value", JSObject.NULL);
        try {
            File file = fileFor(key);
            if (file.exists()) {
                byte[] raw = readAll(file);
                Cipher cipher = Cipher.getInstance(TRANSFORMATION);
                cipher.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(TAG_BITS, raw, 0, IV_BYTES));
                byte[] plain = cipher.doFinal(raw, IV_BYTES, raw.length - IV_BYTES);
                result.put("value", new String(plain, StandardCharsets.UTF_8));
            }
        } catch (Exception e) {
            // Unreadable (another device's file, a reset Keystore): treated as absent.
            Log.w(TAG, "get failed: " + e.getClass().getSimpleName());
        }
        call.resolve(result);
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String key = call.getString("key");
        if (!validKey(key)) {
            call.reject("Invalid key", "INVALID");
            return;
        }
        try {
            File file = fileFor(key);
            if (file.exists() && !file.delete()) throw new IllegalStateException("delete failed");
            call.resolve();
        } catch (Exception e) {
            Log.w(TAG, "remove failed: " + e.getClass().getSimpleName());
            call.reject("Could not remove the entry", "STORE_FAILED");
        }
    }

    @PluginMethod
    public void clear(PluginCall call) {
        File dir = new File(getContext().getFilesDir(), "secure-store");
        File[] files = dir.listFiles();
        boolean ok = true;
        if (files != null) for (File file : files) ok &= file.delete();
        if (ok) call.resolve();
        else call.reject("Could not clear the store", "STORE_FAILED");
    }

    private static byte[] readAll(File file) throws IOException {
        try (FileInputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] chunk = new byte[4096];
            int n;
            while ((n = in.read(chunk)) != -1) out.write(chunk, 0, n);
            return out.toByteArray();
        }
    }

    private static boolean validKey(String key) {
        return key != null && KEY_PATTERN.matcher(key).matches();
    }

    private File fileFor(String key) throws Exception {
        File dir = new File(getContext().getFilesDir(), "secure-store");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("no store dir");
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8));
        StringBuilder name = new StringBuilder();
        for (byte b : digest) name.append(String.format("%02x", b));
        return new File(dir, name.toString());
    }

    private static synchronized SecretKey secretKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE);
        keyStore.load(null);
        if (keyStore.containsAlias(KEY_ALIAS)) {
            return ((KeyStore.SecretKeyEntry) keyStore.getEntry(KEY_ALIAS, null)).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }
}

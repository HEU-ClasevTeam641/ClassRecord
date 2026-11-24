package site.folink.classrecord;

import android.Manifest;
import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "MicrophoneCapture",
    permissions = @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
)
public class MicrophoneCapturePlugin extends Plugin {
    private static final int SAMPLE_RATE = 16000;
    private AudioRecord recorder;
    private Thread reader;
    private volatile boolean capturing;

    private AudioDeviceInfo[] inputs() {
        AudioManager manager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        return manager.getDevices(AudioManager.GET_DEVICES_INPUTS);
    }

    private String label(AudioDeviceInfo device) {
        return device.getType() == AudioDeviceInfo.TYPE_BUILTIN_MIC
            ? "手机内置麦克风" : device.getProductName().toString();
    }

    @PluginMethod
    public void listInputs(PluginCall call) {
        JSArray inputs = new JSArray();
        for (AudioDeviceInfo device : inputs()) {
            inputs.put(new JSObject().put("id", Integer.toString(device.getId())).put("label", label(device)));
        }
        call.resolve(new JSObject().put("inputs", inputs));
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermission");
            return;
        }
        startCapture(call);
    }

    @PermissionCallback
    private void microphonePermission(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("未授予麦克风权限");
            return;
        }
        startCapture(call);
    }

    private synchronized void startCapture(PluginCall call) {
        if (recorder != null) {
            call.reject("麦克风正在录制");
            return;
        }
        AudioDeviceInfo selected = null;
        for (AudioDeviceInfo device : inputs()) {
            if (Integer.toString(device.getId()).equals(call.getString("inputId"))) {
                selected = device;
                break;
            }
        }
        if (selected == null) {
            call.reject("所选麦克风已断开");
            return;
        }
        String captureId = call.getString("captureId");
        try {
            int channel = AudioFormat.CHANNEL_IN_MONO;
            int encoding = AudioFormat.ENCODING_PCM_16BIT;
            int minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, channel, encoding);
            if (minBuffer <= 0) throw new IllegalStateException();
            recorder = new AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, channel, encoding, Math.max(minBuffer, 16000));
            if (recorder.getState() != AudioRecord.STATE_INITIALIZED || !recorder.setPreferredDevice(selected)) {
                throw new IllegalStateException();
            }
            recorder.startRecording();
            capturing = true;
            AudioRecord source = recorder;
            int deviceId = selected.getId();
            String deviceLabel = label(selected);
            reader = new Thread(() -> read(source, deviceId, deviceLabel, captureId, call), "classrecord-microphone");
            reader.start();
        } catch (RuntimeException failure) {
            stopCapture();
            call.reject("无法打开所选麦克风");
        }
    }

    private void read(AudioRecord source, int deviceId, String deviceLabel, String captureId, PluginCall startCall) {
        short[] samples = new short[3200];
        byte[] pcm = new byte[samples.length * 2];
        boolean confirmed = false;
        try {
            for (int reads = 0; capturing; reads++) {
                int count = source.read(samples, 0, samples.length, AudioRecord.READ_BLOCKING);
                if (!capturing) break;
                if (count <= 0) throw new IllegalStateException("麦克风读取中断");
                AudioDeviceInfo route = source.getRoutedDevice();
                if (route == null || route.getId() != deviceId) {
                    if (!confirmed && reads < 5) continue;
                    throw new IllegalStateException("系统未使用所选麦克风，请重新选择录音输入");
                }
                if (!confirmed) {
                    confirmed = true;
                    startCall.resolve(new JSObject().put("sampleRate", SAMPLE_RATE).put("label", deviceLabel));
                }
                for (int index = 0; index < count; index++) {
                    pcm[index * 2] = (byte) samples[index];
                    pcm[index * 2 + 1] = (byte) (samples[index] >> 8);
                }
                notifyListeners("audio", new JSObject()
                    .put("captureId", captureId)
                    .put("pcm", Base64.encodeToString(pcm, 0, count * 2, Base64.NO_WRAP)));
            }
            if (!confirmed) startCall.reject("麦克风已停止");
        } catch (RuntimeException failure) {
            String message = failure.getMessage();
            if (!confirmed) {
                startCall.reject(message);
            } else if (capturing) {
                notifyListeners("captureError", new JSObject().put("captureId", captureId).put("message", message));
            }
        }
    }

    private synchronized void stopCapture() {
        capturing = false;
        if (recorder == null) return;
        if (recorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) recorder.stop();
        if (reader != null) {
            try {
                reader.join();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        }
        recorder.release();
        recorder = null;
        reader = null;
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopCapture();
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        stopCapture();
        super.handleOnDestroy();
    }
}

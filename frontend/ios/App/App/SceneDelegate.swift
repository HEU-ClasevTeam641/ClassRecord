import UIKit
import Capacitor
import AVFoundation

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = ClassRecordBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

final class ClassRecordBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(MicrophoneCapturePlugin())
    }
}

@objc(MicrophoneCapturePlugin)
final class MicrophoneCapturePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "MicrophoneCapturePlugin"
    let jsName = "MicrophoneCapture"
    let pluginMethods = [
        CAPPluginMethod(name: "listInputs", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    private let session = AVAudioSession.sharedInstance()
    private var engine: AVAudioEngine?
    private var captureId: String?
    private var inputId: String?
    private var observers: [NSObjectProtocol] = []

    private func label(_ input: AVAudioSessionPortDescription) -> String {
        input.portType == .builtInMic ? "手机内置麦克风" : input.portName
    }

    @objc func listInputs(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let inputs = self.session.availableInputs ?? []
            call.resolve(["inputs": inputs.map { ["id": $0.uid, "label": self.label($0)] }])
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        session.requestRecordPermission { granted in
            DispatchQueue.main.async {
                guard granted else {
                    call.reject("未授予麦克风权限")
                    return
                }
                self.startCapture(call)
            }
        }
    }

    private func startCapture(_ call: CAPPluginCall) {
        guard captureId == nil else {
            call.reject("麦克风正在录制")
            return
        }
        guard let requestedInput = call.getString("inputId"),
              let requestedCapture = call.getString("captureId"),
              let input = session.availableInputs?.first(where: { $0.uid == requestedInput }) else {
            call.reject("所选麦克风已断开")
            return
        }
        do {
            try session.setActive(true)
            try session.setPreferredInput(input)
        } catch {
            call.reject("无法打开所选麦克风")
            return
        }
        captureId = requestedCapture
        inputId = requestedInput
        waitForInput(input, capture: requestedCapture, retries: 10, call: call)
    }

    private func waitForInput(
        _ input: AVAudioSessionPortDescription, capture: String, retries: Int, call: CAPPluginCall
    ) {
        guard captureId == capture else {
            call.reject("麦克风已停止")
            return
        }
        if !hasSelectedRoute() {
            guard retries > 0 else {
                stopCapture()
                call.reject("系统未使用所选麦克风，请重新选择录音输入")
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                self.waitForInput(input, capture: capture, retries: retries - 1, call: call)
            }
            return
        }

        let source = AVAudioEngine()
        let node = source.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0,
              let mono = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: format, to: mono) else {
            stopCapture()
            call.reject("所选麦克风的音频格式不可用")
            return
        }
        node.installTap(onBus: 0, bufferSize: 8192, format: nil) { [weak self] buffer, _ in
            guard buffer.format == format else { return }
            let frames = AVAudioFrameCount(ceil(Double(buffer.frameLength) * mono.sampleRate / format.sampleRate))
            guard let output = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: frames) else { return }
            var suppliedInput = false
            var error: NSError?
            let status = converter.convert(to: output, error: &error) { _, inputStatus in
                if suppliedInput {
                    inputStatus.pointee = .noDataNow
                    return nil
                }
                suppliedInput = true
                inputStatus.pointee = .haveData
                return buffer
            }
            if status == .error {
                DispatchQueue.main.async {
                    guard let self = self, self.captureId == capture else { return }
                    self.failCapture("无法转换麦克风音频")
                }
                return
            }
            guard output.frameLength > 0, let samples = output.int16ChannelData?[0] else { return }
            let encoded = Data(bytes: samples, count: Int(output.frameLength) * 2).base64EncodedString()
            DispatchQueue.main.async {
                guard let self = self, self.captureId == capture else { return }
                guard self.hasSelectedRoute() else {
                    self.failCapture("所选麦克风已切换，请重新选择录音输入")
                    return
                }
                self.notifyListeners("audio", data: ["captureId": capture, "pcm": encoded])
            }
        }
        engine = source
        do {
            try source.start()
            guard hasSelectedRoute() else {
                stopCapture()
                call.reject("系统未使用所选麦克风，请重新选择录音输入")
                return
            }
            observeCapture(source)
            call.resolve(["sampleRate": Int(mono.sampleRate), "label": label(input)])
        } catch {
            stopCapture()
            call.reject("无法启动所选麦克风")
        }
    }

    private func hasSelectedRoute() -> Bool {
        guard let inputId = inputId else { return false }
        return session.currentRoute.inputs.contains { $0.uid == inputId }
    }

    private func observeCapture(_ source: AVAudioEngine) {
        let center = NotificationCenter.default
        observers.append(center.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: session, queue: .main
        ) { [weak self] _ in
            guard let self = self, self.engine === source, !self.hasSelectedRoute() else { return }
            self.failCapture("所选麦克风已切换，请重新选择录音输入")
        })
        observers.append(center.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: source, queue: nil
        ) { [weak self, weak source] _ in
            DispatchQueue.main.async {
                guard let self = self, let source = source, self.engine === source else { return }
                self.failCapture("麦克风配置已变化，请继续录制")
            }
        })
        observers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: .main
        ) { [weak self] notification in
            guard let self = self, self.engine === source,
                  notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue else { return }
            self.failCapture("麦克风被系统中断，请继续录制")
        })
    }

    private func failCapture(_ message: String) {
        guard let capture = captureId else { return }
        stopCapture()
        notifyListeners("captureError", data: ["captureId": capture, "message": message])
    }

    private func stopCapture() {
        guard captureId != nil else { return }
        captureId = nil
        inputId = nil
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
        observers.removeAll()
        engine?.stop()
        engine?.inputNode.removeTap(onBus: 0)
        engine = nil
        try? session.setPreferredInput(nil)
    }

    @objc func stop(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.stopCapture()
            call.resolve()
        }
    }
}

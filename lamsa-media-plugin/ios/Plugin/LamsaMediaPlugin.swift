import Foundation
import Capacitor
import Photos

// Saves a video already written to disk (by @capacitor/filesystem, on the
// JS side -- see ../../iap-bridge/src/main.js) directly into the iOS
// Photos library. Written in-house rather than pulling in a third-party
// plugin: the one published option for this, @capacitor-community/media,
// ships a CocoaPods-only podspec with no Package.swift, which this
// project's SPM-only iOS build silently drops (see package.json's own
// description for how that was confirmed).
@objc(LamsaMediaPlugin)
public class LamsaMediaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LamsaMediaPlugin"
    public let jsName = "LamsaMedia"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "saveVideo", returnType: CAPPluginReturnPromise)
    ]

    @objc func saveVideo(_ call: CAPPluginCall) {
        guard let path = call.getString("path"), let url = URL(string: path) else {
            call.reject("path is required")
            return
        }

        // .addOnly is enough for this (never needs to read back the
        // library) and maps to NSPhotoLibraryAddUsageDescription rather
        // than the broader NSPhotoLibraryUsageDescription -- a narrower,
        // more honest permission ask for what this actually does.
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                call.reject("Photo library access was not granted")
                return
            }
            PHPhotoLibrary.shared().performChanges({
                PHAssetCreationRequest.creationRequestForAssetFromVideo(atFileURL: url)
            }) { success, error in
                if success {
                    call.resolve()
                } else {
                    call.reject(error?.localizedDescription ?? "Failed to save video", nil, error)
                }
            }
        }
    }
}

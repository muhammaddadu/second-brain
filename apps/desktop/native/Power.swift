// Report power transitions without a timer or a sleep assertion. The parent owns stdin.
import Foundation
import IOKit.ps

func reportPower() {
    let process = ProcessInfo.processInfo
    let info = IOPSCopyPowerSourcesInfo().takeRetainedValue()
    let source = IOPSGetProvidingPowerSourceType(info).takeUnretainedValue() as String
    let cool = process.thermalState == .nominal || process.thermalState == .fair
    var allowed = source == kIOPSACPowerValue && cool
    if #available(macOS 12, *) { allowed = allowed && !process.isLowPowerModeEnabled }
    print(allowed ? "ready" : "pause")
    fflush(stdout)
}

guard let source = IOPSNotificationCreateRunLoopSource({ _ in reportPower() }, nil) else { exit(1) }
CFRunLoopAddSource(CFRunLoopGetMain(), source.takeRetainedValue(), .defaultMode)
let center = NotificationCenter.default
center.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { _ in reportPower() }
if #available(macOS 12, *) {
    center.addObserver(forName: .NSProcessInfoPowerStateDidChange, object: nil, queue: .main) { _ in reportPower() }
}
FileHandle.standardInput.readabilityHandler = { file in
    if file.availableData.isEmpty { exit(0) }
}
reportPower()
RunLoop.main.run()

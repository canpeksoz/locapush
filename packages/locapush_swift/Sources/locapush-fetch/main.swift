import Foundation
import LocapushKit

// Build-time step: copy the current release into the app, so first launch has strings offline.
//   swift run locapush-fetch <projectId> <output folder> [bundle base URL]
// Add the output folder to the app target as a folder reference named `Locapush`.

let args = CommandLine.arguments
guard args.count >= 3 else {
  print("usage: locapush-fetch <projectId> <output folder> [bundle base URL]")
  exit(2)
}
let base = args.count > 3 ? URL(string: args[3])! : Locapush.defaultBundleBaseURL
do {
  let changed = try await Locapush.download(
    projectId: args[1], bundleBaseURL: base, into: URL(fileURLWithPath: args[2]))
  print(changed ? "Fetched the latest release into \(args[2])" : "Already up to date")
} catch {
  print("locapush-fetch failed: \(error)")
  exit(1)
}

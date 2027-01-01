// Libraries on the disk for tests: a temporary folder with files as a build or an install leaves them.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const dirs: string[] = [];
export const clearDisk = () => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));

// A folder with these files; `$ROOT` in a text is the folder itself.
export function disk(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mw-libraries-")));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text.replaceAll("$ROOT", root.replaceAll("\\", "/")));
  }
  return root;
}
export const empty = (...names: string[]) => Object.fromEntries(names.map((name) => [name, ""]));

// As OpenCV lies on the disk after a build that wasn't installed: headers in every module, some written by the build, and
// its Python package beside them.
export const buildTree = {
  "opencv/include/opencv2/opencv.hpp": "", "opencv/modules/core/include/opencv2/core.hpp": "", "opencv/modules/java/include/jni.hpp": "",
  "opencv/3rdparty/zlib/include/zlib.h": "", "opencv/Builds/opencv2/opencv_modules.hpp": "", "opencv/Builds/lib/libopencv_core.so": "",
  "opencv/Builds/OpenCVConfig.cmake": `set(__OpenCV_INCLUDE_DIRS "$ROOT/opencv/Builds" "$ROOT/opencv/include" "$ROOT/opencv/modules/core/include" "$ROOT/opencv/gone")
set(OpenCV_INCLUDE_DIRS "")
include_directories(BEFORE "\${OpenCV_INCLUDE_DIRS}")`,
  "opencv/Builds/unix-install/OpenCVConfig.cmake": `set(__OpenCV_INCLUDE_DIRS "\${OpenCV_INSTALL_PATH}/include/opencv5")`,
  ...empty(
    "opencv/Builds/python_loader/setup.py", "opencv/Builds/python_loader/cv2/__init__.py", "opencv/Builds/python_loader/cv2/utils/__init__.py",
    "opencv/modules/python/package/cv2/__init__.py", "opencv/docs_sphinx/helpers/__init__.py", "opencv/platforms/ios/__init__.py",
  ),
};

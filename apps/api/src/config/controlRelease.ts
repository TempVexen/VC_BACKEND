const semverPattern = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

const version = "1.0.2";
const feedUrl = "https://updates.vexen.cloud/stable/win32/x64/";
const installerUrl = "https://updates.vexen.cloud/downloads/windows/x64/VEXEN-Control-Setup.exe";
const releaseNotes = "Mejoras visuales y de sincronización en tiempo real, preservación de cambios durante la edición y correcciones generales de estabilidad.";

if (!semverPattern.test(version)) {
  throw new Error(
    "La versión pública de VEXEN CONTROL no utiliza un formato semver válido."
  );
}

let parsedFeedUrl: URL;
let parsedInstallerUrl: URL;

try {
  parsedFeedUrl = new URL(feedUrl);
  parsedInstallerUrl = new URL(installerUrl);
} catch {
  throw new Error(
    "Las URLs públicas de VEXEN CONTROL no son válidas."
  );
}

if (
  parsedFeedUrl.protocol !== "https:" ||
  parsedInstallerUrl.protocol !== "https:"
) {
  throw new Error(
    "Las URLs públicas de VEXEN CONTROL deben utilizar HTTPS."
  );
}

/**
 * Fuente de verdad de la release pública de VEXEN CONTROL.
 *
 * Política actual: solo existe el canal stable y toda release pública es
 * obligatoria. Por eso minimumVersion siempre coincide con version.
 * El entorno DEV es 100 % local y no utiliza este feed para publicar builds.
 */
export const controlRelease = Object.freeze({
  version,
  minimumVersion: version,
  channel: "stable" as const,
  platform: "win32" as const,
  arch: "x64" as const,
  feedUrl: parsedFeedUrl.toString(),
  installerUrl: parsedInstallerUrl.toString(),
  releaseNotes
});
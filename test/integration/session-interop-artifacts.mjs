const version = '7.21.5';
const releases = 'https://github.com/ai-ecoverse/slicc-extension/releases/download';
const tag = 'candidate-pr643-2c1fbff-7.21.5';

export const sessionInteropArtifacts = Object.freeze({
  stable: Object.freeze({
    version,
    url: `${releases}/v7.21.5/slicc-extension.zip`,
    sha256: 'f4bac8cff1a6126e16d7629501f46e5e0f1094578e13c9097b0eabcf57da99b4',
  }),
  candidate: Object.freeze({
    version,
    url: `${releases}/${tag}/slicc-extension-${tag}.zip`,
    sha256: '1e5c89ae2049199ce896456f9b72369b4a5e151246c7f8a176140e53f7ea82c4',
  }),
});

export function sessionInteropPin(label, version, sha256) {
  const artifact = Object.hasOwn(sessionInteropArtifacts, label) && sessionInteropArtifacts[label];
  if (!artifact || artifact.version !== version || artifact.sha256 !== sha256)
    throw new Error('session interop artifact does not match its verified pin');
  return artifact;
}

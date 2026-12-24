export function traceRtc() {
  const started = Date.now();
  const seen = [];
  globalThis.rtcSeen = () => seen.slice(-6);
  const kindOf = (candidate) =>
    `${candidate.type ?? '?'}/${/\.local$/.test(candidate.address ?? '') ? 'mdns' : 'address'}`;
  globalThis.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(...args) {
      super(...args);
      const log = [];
      const note = (what) => log.push(`${Date.now() - started} ${what}`);
      seen.push({ at: new Date().toISOString(), log });
      this.note = note;
      this.addEventListener('signalingstatechange', () => note(`signaling ${this.signalingState}`));
      this.addEventListener('iceconnectionstatechange', () =>
        note(`ice ${this.iceConnectionState}`)
      );
      this.addEventListener('connectionstatechange', () => note(`link ${this.connectionState}`));
      this.addEventListener('icecandidate', ({ candidate }) => {
        if (candidate?.candidate) note(`own ${kindOf(candidate)}`);
      });
      this.addEventListener('datachannel', ({ channel }) => note(`channel ${channel.label}`));
    }
    async addIceCandidate(candidate) {
      this.note(`other ${candidate?.candidate ? kindOf(new RTCIceCandidate(candidate)) : 'end'}`);
      return super.addIceCandidate(candidate).catch((error) => {
        this.note(`candidate refused: ${error.message}`);
        throw error;
      });
    }
    close() {
      if (this.signalingState !== 'closed') this.note('closed here');
      super.close();
    }
  };
}

export const rtcSeen = (page) =>
  page
    .evaluate(() => JSON.stringify(globalThis.rtcSeen?.() ?? 'no trace'))
    .catch((error) => `no answer: ${error.message}`);

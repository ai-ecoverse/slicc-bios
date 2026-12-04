export class FakeChannel extends EventTarget {
  constructor(label, remote) {
    super();
    this.label = label;
    this.remote = remote;
    this.readyState = 'connecting';
    this.binaryType = 'arraybuffer';
    this.bufferedAmount = 0;
  }

  send(data) {
    queueMicrotask(() => this.remote.dispatchEvent(new MessageEvent('message', { data })));
  }

  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatchEvent(new Event('close'));
    if (this.remote.readyState !== 'closed') this.remote.close();
  }

  open() {
    if (this.readyState === 'open') return;
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
}

export class FakePeer extends EventTarget {
  constructor() {
    super();
    this.connectionState = 'new';
    this.localDescription = null;
    this.remoteDescription = null;
    this.mate = null;
  }

  pair(other) {
    this.mate = other;
    other.mate = this;
  }

  createDataChannel(label) {
    const local = new FakeChannel(label, null);
    const remote = new FakeChannel(label, local);
    local.remote = remote;
    queueMicrotask(() => {
      this.mate?.dispatchEvent(Object.assign(new Event('datachannel'), { channel: remote }));
      queueMicrotask(() => {
        remote.open();
        local.open();
      });
    });
    return local;
  }

  async createOffer() {
    return { type: 'offer', sdp: 'o' };
  }

  async createAnswer() {
    return { type: 'answer', sdp: 'a' };
  }

  async setLocalDescription(desc) {
    this.localDescription = desc;
  }

  async setRemoteDescription(desc) {
    this.remoteDescription = desc;
    this.connectionState = 'connected';
    this.dispatchEvent(new Event('connectionstatechange'));
  }

  async addIceCandidate() {}

  close() {
    this.connectionState = 'closed';
  }
}

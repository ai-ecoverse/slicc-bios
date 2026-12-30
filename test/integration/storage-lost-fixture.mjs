export function cutOff() {
  window.cutOff = true;
  const { getDirectoryHandle } = FileSystemDirectoryHandle.prototype;
  const { getDirectory } = StorageManager.prototype;
  let renewed = false;
  const lost = async () => {
    if (renewed) throw new DOMException('The object is in an invalid state.', 'InvalidStateError');
    throw new DOMException('Connection is lost', 'UnknownError');
  };
  for (const name of ['getDirectoryHandle', 'getFileHandle', 'removeEntry', 'resolve'])
    FileSystemDirectoryHandle.prototype[name] = lost;
  for (const name of ['getFile', 'createWritable']) FileSystemFileHandle.prototype[name] = lost;
  StorageManager.prototype.getDirectory = async function () {
    if (window.storageAway) throw new DOMException('Connection is lost', 'UnknownError');
    const root = await getDirectory.call(this);
    renewed = true;
    root.getDirectoryHandle = getDirectoryHandle;
    return root;
  };
}

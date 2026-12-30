export function cutOff() {
  window.cutOff = true;
  const { getDirectoryHandle } = FileSystemDirectoryHandle.prototype;
  const { getDirectory } = StorageManager.prototype;
  const lost = async () => {
    throw new DOMException('Connection is lost', 'UnknownError');
  };
  for (const name of ['getDirectoryHandle', 'getFileHandle', 'removeEntry', 'resolve'])
    FileSystemDirectoryHandle.prototype[name] = lost;
  for (const name of ['getFile', 'createWritable']) FileSystemFileHandle.prototype[name] = lost;
  StorageManager.prototype.getDirectory = async function () {
    if (window.storageAway) return lost();
    const root = await getDirectory.call(this);
    root.getDirectoryHandle = getDirectoryHandle;
    return root;
  };
}

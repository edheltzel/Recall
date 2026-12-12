import { dlopen, read, type Pointer } from 'bun:ffi';
import { getSystemErrorName } from 'node:util';

const RENAME_EXCL = 4;
const RENAME_NOREPLACE = 1;
const AT_FDCWD = -100;

export function renameExclusive(from: string, to: string): void {
  if (from.includes('\0') || to.includes('\0')) throw new Error('Invalid NUL in database path');
  const source = Buffer.from(from + '\0');
  const target = Buffer.from(to + '\0');
  const check = (result: number, errno: Pointer | null) => {
    if (result === 0) return;
    const code = errno && read.i32(errno);
    throw new Error(`cannot move ${from} to ${to} without replacing files (${code ? getSystemErrorName(-code) : 'rename failed'})`);
  };

  if (process.platform === 'darwin') {
    const libc = dlopen('/usr/lib/libSystem.B.dylib', {
      renamex_np: { args: ['buffer', 'buffer', 'u32'], returns: 'i32' },
      __error: { args: [], returns: 'ptr' },
    });
    try {
      const errno = libc.symbols.__error();
      check(libc.symbols.renamex_np(source, target, RENAME_EXCL), errno);
    } finally {
      libc.close();
    }
  } else if (process.platform === 'linux') {
    const libc = dlopen('libc.so.6', {
      renameat2: { args: ['i32', 'buffer', 'i32', 'buffer', 'u32'], returns: 'i32' },
      __errno_location: { args: [], returns: 'ptr' },
    });
    try {
      const errno = libc.symbols.__errno_location();
      check(libc.symbols.renameat2(AT_FDCWD, source, AT_FDCWD, target, RENAME_NOREPLACE), errno);
    } finally {
      libc.close();
    }
  } else {
    throw new Error(`Atomic no-replace moves are not supported on ${process.platform}`);
  }
}

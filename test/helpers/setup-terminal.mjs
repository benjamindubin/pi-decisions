// Runs a command in a pseudo-terminal, typing each reply once its prompt has appeared, and prints what it showed.
// Pass it to python3 -c, then the replies as JSON ([prompt, typed] pairs), then the command and its arguments.
export const TERMINAL = `
import json, os, pty, sys
replies = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
out = b""
seen = 0
while True:
    try:
        data = os.read(fd, 1024)
    except OSError:
        break
    if not data:
        break
    out += data
    while replies and replies[0][0].encode() in out[seen:]:
        seen = out.index(replies[0][0].encode(), seen) + len(replies[0][0])
        os.write(fd, replies.pop(0)[1].encode())
os.waitpid(pid, 0)
sys.stdout.write(out.decode("utf8", "replace"))
`;

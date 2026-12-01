# subreaper.py <cmd...>: 이 프로세스를 child subreaper 로 만든 뒤 cmd 로 exec 한다. 부모를 잃은 hook 은 이 프로세스(node --test)에 입양되고,
# node 는 자기가 띄운 자식만 waitpid 하므로 입양된 좀비를 거두지 않는다. 바쁜 입양 프로세스가 회수를 늦추는 상황을 끝까지 늘린 것이다.
import ctypes, os, sys
assert ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) == 0
os.execvp(sys.argv[1], sys.argv[1:])

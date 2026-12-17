// Lets Chrome's WebRTC find the network under gVisor (GKE Sandbox).
//
// Chrome learns the machine's network addresses from a netlink socket that it also
// subscribes to address and link changes (bind with nl_groups != 0). gVisor does not
// support netlink multicast groups, so that bind fails with EOPNOTSUPP. Chrome then
// treats the machine as having no network, and WebRTC gathers no ICE candidates: the
// bot joins Meet but no audio ever flows.
//
// A pod's network never changes, so the change notifications are not needed. When an
// AF_NETLINK bind fails with EOPNOTSUPP and asked for groups, retry it once with
// nl_groups = 0: the socket still answers Chrome's address queries, it is just never
// told of changes. Every other bind is passed through untouched, so outside gVisor
// (a normal kernel, where the first bind succeeds) this does nothing.
//
// Loaded into Chrome only, via LD_PRELOAD in the meet-bot-chrome wrapper (Dockerfile).
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <linux/netlink.h>
#include <string.h>
#include <sys/socket.h>

int bind(int fd, const struct sockaddr *addr, socklen_t len) {
  static int (*real_bind)(int, const struct sockaddr *, socklen_t);
  if (!real_bind) real_bind = (int (*)(int, const struct sockaddr *, socklen_t))dlsym(RTLD_NEXT, "bind");

  int r = real_bind(fd, addr, len);
  if (r < 0 && errno == EOPNOTSUPP && addr && addr->sa_family == AF_NETLINK &&
      len >= sizeof(struct sockaddr_nl)) {
    struct sockaddr_nl nl;
    memcpy(&nl, addr, sizeof nl);
    if (nl.nl_groups != 0) {
      nl.nl_groups = 0;
      r = real_bind(fd, (const struct sockaddr *)&nl, sizeof nl);
    }
  }
  return r;
}

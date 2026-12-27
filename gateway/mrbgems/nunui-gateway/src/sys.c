// The few POSIX calls nunui-gateway needs, on plain file descriptors.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <dirent.h>
#include <stdio.h>
#include <sys/file.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/random.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#include <mruby.h>
#include <mruby/array.h>
#include <mruby/string.h>

static void
sys_fail(mrb_state *mrb, const char *what)
{
  mrb_raisef(mrb, E_RUNTIME_ERROR, "%s: %s", what, strerror(errno));
}

// preload/quickack.c, compiled. See mrbgem.rake.
extern const unsigned char nunui_quickack_so[];
extern const size_t nunui_quickack_so_size;

// Writes the library into a file in memory, and its path and that of the ones
// already in LD_PRELOAD into value. The path goes through our own descriptor, as
// passt starts itself again and may have closed its descriptors by then.
// false when that is not possible: passt works without the library too.
static bool
quickack_preload(char *value, size_t size)
{
  static int fd = -1;
  if (fd < 0) {
    int file = memfd_create("nunui-quickack", MFD_CLOEXEC);
    if (file < 0) return false;
    if (write(file, nunui_quickack_so, nunui_quickack_so_size) != (ssize_t)nunui_quickack_so_size) {
      close(file);
      return false;
    }
    fd = file;
  }
  const char *others = getenv("LD_PRELOAD");
  int length = snprintf(value, size, "/proc/%d/fd/%d%s%s", (int)getpid(), fd, others ? ":" : "", others ? others : "");
  return length > 0 && (size_t)length < size;
}

// Sys.open_serial(path) -> fd. Raw, 8 bits, no flow control, non-blocking, and
// nobody else can open it meanwhile. DTR rises here and falls at the close,
// which is how the AtomS3U knows that we are there.
static mrb_value
sys_open_serial(mrb_state *mrb, mrb_value self)
{
  const char *path;
  mrb_get_args(mrb, "z", &path);
  int fd = open(path, O_RDWR | O_NOCTTY | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) sys_fail(mrb, path);
  struct termios t;
  if (tcgetattr(fd, &t) == 0) {
    ioctl(fd, TIOCEXCL);
    cfmakeraw(&t);
    cfsetspeed(&t, B115200); // USB ignores it, but 0 would drop DTR
    t.c_cflag |= CLOCAL | CREAD | HUPCL;
    tcsetattr(fd, TCSANOW, &t);
    tcflush(fd, TCIOFLUSH);
  }
  return mrb_fixnum_value(fd);
}

// Sys.flush_input(fd): forgets what has arrived but was not read yet.
static mrb_value
sys_flush_input(mrb_state *mrb, mrb_value self)
{
  mrb_int fd;
  mrb_get_args(mrb, "i", &fd);
  tcflush((int)fd, TCIFLUSH);
  return mrb_nil_value();
}

// Sys.spawn(argv, fd_index) -> [pid, fd]. Starts argv with one end of a
// socket pair, whose number replaces argv[fd_index]; with a fd_index of nil
// there is no pair and fd is nil. The child dies with us, and ends with 127
// when argv[0] is not there. argv is passt, so it gets preload/quickack.c.
static mrb_value
sys_spawn(mrb_state *mrb, mrb_value self)
{
  mrb_value argv, index;
  mrb_get_args(mrb, "Ao", &argv, &index);
  mrb_int argc = RARRAY_LEN(argv);
  mrb_int fd_index = mrb_nil_p(index) ? -1 : mrb_integer(mrb_to_int(mrb, index));
  if (argc < 1 || argc > 63 || fd_index >= argc) mrb_raise(mrb, E_ARGUMENT_ERROR, "bad argv");
  // Everything that can raise comes before the fork.
  char *args[64] = { 0 };
  char number[16];
  char preload[PATH_MAX];
  bool has_preload = quickack_preload(preload, sizeof(preload));
  for (mrb_int i = 0; i < argc; i++) {
    args[i] = i == fd_index ? number : (char *)mrb_string_value_cstr(mrb, &RARRAY_PTR(argv)[i]);
  }
  mrb_value result = mrb_ary_new_capa(mrb, 2);
  int pair[2] = { -1, -1 };
  if (fd_index >= 0) {
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair) < 0) sys_fail(mrb, "socketpair");
    snprintf(number, sizeof(number), "%d", pair[1]);
  }
  pid_t parent = getpid();
  pid_t pid = fork();
  if (pid < 0) {
    int error = errno;
    if (fd_index >= 0) {
      close(pair[0]);
      close(pair[1]);
    }
    errno = error;
    sys_fail(mrb, "fork");
  }
  if (pid == 0) {
    prctl(PR_SET_PDEATHSIG, SIGTERM);
    if (getppid() != parent) _exit(127);
    signal(SIGPIPE, SIG_DFL);
    if (fd_index >= 0) fcntl(pair[1], F_SETFD, 0); // survives exec
    if (has_preload) setenv("LD_PRELOAD", preload, 1);
    execvp(args[0], args);
    _exit(127);
  }
  mrb_ary_push(mrb, result, mrb_fixnum_value(pid));
  if (fd_index >= 0) {
    close(pair[1]);
    fcntl(pair[0], F_SETFL, fcntl(pair[0], F_GETFL) | O_NONBLOCK);
    mrb_ary_push(mrb, result, mrb_fixnum_value(pair[0]));
  } else {
    mrb_ary_push(mrb, result, mrb_nil_value());
  }
  return result;
}

// Sys.poll(fds, ms) -> the fds that can be read (or have hung up).
static mrb_value
sys_poll(mrb_state *mrb, mrb_value self)
{
  mrb_value fds;
  mrb_int ms;
  mrb_get_args(mrb, "Ai", &fds, &ms);
  mrb_int n = RARRAY_LEN(fds);
  if (n > 16) mrb_raise(mrb, E_ARGUMENT_ERROR, "too many fds");
  struct pollfd p[16];
  for (mrb_int i = 0; i < n; i++) {
    p[i].fd = (int)mrb_integer(RARRAY_PTR(fds)[i]);
    p[i].events = POLLIN;
    p[i].revents = 0;
  }
  int got = poll(p, n, (int)ms);
  mrb_value ready = mrb_ary_new(mrb);
  if (got <= 0) return ready;
  for (mrb_int i = 0; i < n; i++) {
    if (p[i].revents) mrb_ary_push(mrb, ready, mrb_fixnum_value(p[i].fd));
  }
  return ready;
}

// Sys.read(fd, max) -> String, "" at the end, or nil if nothing is there now.
static mrb_value
sys_read(mrb_state *mrb, mrb_value self)
{
  mrb_int fd, max;
  mrb_get_args(mrb, "ii", &fd, &max);
  if (max < 1 || max > 65536) mrb_raise(mrb, E_ARGUMENT_ERROR, "bad size");
  mrb_value s = mrb_str_new(mrb, NULL, max);
  ssize_t n = read((int)fd, RSTRING_PTR(s), max);
  if (n < 0) {
    if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return mrb_nil_value();
    return mrb_str_new(mrb, NULL, 0); // a pulled plug reads as the end
  }
  return mrb_str_resize(mrb, s, n);
}

// Sys.write(fd, data, ms = 1000) -> true once all is written, waiting up to ms
// each time the other side is slow; false if it does not take it, and then a
// part may have been written.
static mrb_value
sys_write(mrb_state *mrb, mrb_value self)
{
  mrb_int fd;
  const char *data;
  mrb_int len, ms = 1000;
  mrb_get_args(mrb, "is|i", &fd, &data, &len, &ms);
  mrb_int done = 0;
  while (done < len) {
    ssize_t n = write((int)fd, data + done, len - done);
    if (n > 0) {
      done += n;
    } else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) {
      struct pollfd p = { .fd = (int)fd, .events = POLLOUT };
      if (poll(&p, 1, (int)ms) <= 0) return mrb_false_value();
    } else {
      return mrb_false_value();
    }
  }
  return mrb_true_value();
}

static mrb_value
sys_close(mrb_state *mrb, mrb_value self)
{
  mrb_int fd;
  mrb_get_args(mrb, "i", &fd);
  ioctl((int)fd, TIOCNXCL); // only serial ports have it
  close((int)fd);
  return mrb_nil_value();
}

// Sys.exited?(pid) -> the exit status, or nil while it runs.
static mrb_value
sys_exited(mrb_state *mrb, mrb_value self)
{
  mrb_int pid;
  mrb_get_args(mrb, "i", &pid);
  int status = 0;
  pid_t got = waitpid((pid_t)pid, &status, WNOHANG);
  if (got == 0) return mrb_nil_value();
  if (got < 0) return mrb_fixnum_value(-1);
  return mrb_fixnum_value(WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status));
}

static mrb_value
sys_kill(mrb_state *mrb, mrb_value self)
{
  mrb_int pid;
  mrb_get_args(mrb, "i", &pid);
  kill((pid_t)pid, SIGTERM);
  return mrb_nil_value();
}

// Frames.take(buffer) -> a whole frame cut off the front of buffer ("4 bytes
// of length, big endian, then the frame", as passt and QEMU speak), nil if it
// is not all there yet, or false if the length cannot be a frame.
static mrb_value
frames_take(mrb_state *mrb, mrb_value self)
{
  mrb_value buffer;
  mrb_get_args(mrb, "S", &buffer);
  mrb_int have = RSTRING_LEN(buffer);
  if (have < 4) return mrb_nil_value();
  const uint8_t *p = (const uint8_t *)RSTRING_PTR(buffer);
  uint32_t len = ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | p[3];
  if (len < 14 || len > 1600) return mrb_false_value();
  if (have < (mrb_int)len + 4) return mrb_nil_value();
  mrb_value frame = mrb_str_new(mrb, (const char *)p, len + 4);
  mrb_str_modify(mrb, RSTRING(buffer));
  memmove(RSTRING_PTR(buffer), RSTRING_PTR(buffer) + len + 4, have - len - 4);
  mrb_str_resize(mrb, buffer, have - len - 4);
  return frame;
}

static int
unix_address(mrb_state *mrb, const char *path, struct sockaddr_un *address)
{
  memset(address, 0, sizeof(*address));
  address->sun_family = AF_UNIX;
  if (strlen(path) >= sizeof(address->sun_path)) mrb_raise(mrb, E_ARGUMENT_ERROR, "the socket path is too long");
  strcpy(address->sun_path, path);
  return socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
}

// Sys.connect_unix(path) -> fd, or nil when nothing of this user listens there.
static mrb_value
sys_connect_unix(mrb_state *mrb, mrb_value self)
{
  const char *path;
  mrb_get_args(mrb, "z", &path);
  struct stat st;
  if (lstat(path, &st) < 0 || !S_ISSOCK(st.st_mode) || st.st_uid != getuid()) return mrb_nil_value();
  struct sockaddr_un address;
  int fd = unix_address(mrb, path, &address);
  if (fd < 0) sys_fail(mrb, "socket");
  // A local stream socket connects at once or fails, non-blocking or not.
  if (connect(fd, (struct sockaddr *)&address, sizeof(address)) < 0) {
    close(fd);
    return mrb_nil_value();
  }
  return mrb_fixnum_value(fd);
}

// Sys.listen_unix(path) -> fd, for the owner only, or nil when another one of us
// listens there. path.lock is what tells: it stays locked until this process
// ends, however it does, so a socket file that is there then is an old one. The
// lock's file stays, as one that is removed could be locked by two.
static mrb_value
sys_listen_unix(mrb_state *mrb, mrb_value self)
{
  const char *path;
  mrb_get_args(mrb, "z", &path);
  struct sockaddr_un address;
  int fd = unix_address(mrb, path, &address);
  if (fd < 0) sys_fail(mrb, "socket");
  char lock_path[sizeof(address.sun_path) + sizeof(".lock")];
  snprintf(lock_path, sizeof(lock_path), "%s.lock", path);
  int lock = open(lock_path, O_RDWR | O_CREAT | O_CLOEXEC | O_NOFOLLOW, 0600);
  if (lock < 0 || flock(lock, LOCK_EX | LOCK_NB) < 0) {
    int error = errno;
    if (lock >= 0) close(lock);
    close(fd);
    if (error == EWOULDBLOCK) return mrb_nil_value();
    errno = error;
    sys_fail(mrb, lock_path);
  }
  unlink(path);
  mode_t before = umask(0077);
  int bound = bind(fd, (struct sockaddr *)&address, sizeof(address));
  umask(before);
  if (bound < 0 || listen(fd, 8) < 0) {
    int error = errno;
    close(lock);
    close(fd);
    errno = error;
    sys_fail(mrb, path);
  }
  return mrb_fixnum_value(fd); // and lock stays open
}

// Sys.accept(fd) -> fd of the next client, or nil when none waits.
static mrb_value
sys_accept(mrb_state *mrb, mrb_value self)
{
  mrb_int fd;
  mrb_get_args(mrb, "i", &fd);
  int client = accept4((int)fd, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
  if (client < 0) return mrb_nil_value();
  return mrb_fixnum_value(client);
}

// Sys.unlink(path)
static mrb_value
sys_unlink(mrb_state *mrb, mrb_value self)
{
  const char *path;
  mrb_get_args(mrb, "z", &path);
  return mrb_bool_value(unlink(path) == 0);
}

// Sys.entries(dir) -> the names in dir, in no order. [] when there is no such directory.
static mrb_value
sys_entries(mrb_state *mrb, mrb_value self)
{
  const char *path;
  mrb_get_args(mrb, "z", &path);
  mrb_value names = mrb_ary_new(mrb);
  DIR *dir = opendir(path);
  if (!dir) return names;
  struct dirent *entry;
  while ((entry = readdir(dir))) {
    if (entry->d_name[0] == '.') continue;
    mrb_ary_push(mrb, names, mrb_str_new_cstr(mrb, entry->d_name));
  }
  closedir(dir);
  return names;
}

// Sys.random_hex(bytes) -> twice as many hexadecimal digits, fit for a key.
static mrb_value
sys_random_hex(mrb_state *mrb, mrb_value self)
{
  static const char digits[] = "0123456789abcdef";
  mrb_int bytes;
  uint8_t random[64];
  mrb_get_args(mrb, "i", &bytes);
  if (bytes < 1 || bytes > (mrb_int)sizeof(random)) mrb_raise(mrb, E_ARGUMENT_ERROR, "bad size");
  if (getrandom(random, bytes, 0) != bytes) sys_fail(mrb, "getrandom");
  mrb_value hex = mrb_str_new(mrb, NULL, bytes * 2);
  for (mrb_int i = 0; i < bytes; i++) {
    RSTRING_PTR(hex)[i * 2] = digits[random[i] >> 4];
    RSTRING_PTR(hex)[i * 2 + 1] = digits[random[i] & 0xf];
  }
  return hex;
}

// Sys.make_directory(path): with those above it. Does nothing if it is there.
static mrb_value
sys_make_directory(mrb_state *mrb, mrb_value self)
{
  const char *path;
  char part[PATH_MAX];
  mrb_get_args(mrb, "z", &path);
  size_t length = strlen(path);
  if (length >= sizeof(part)) mrb_raise(mrb, E_ARGUMENT_ERROR, "the path is too long");
  for (size_t i = 1; i <= length; i++) {
    if (path[i] != '/' && path[i] != '\0') continue;
    memcpy(part, path, i);
    part[i] = '\0';
    if (mkdir(part, 0777) < 0 && errno != EEXIST) sys_fail(mrb, part);
  }
  return mrb_nil_value();
}

// Sys.write_private(path, data): a file that only its owner can read. The old
// one stays until the new one is complete.
static mrb_value
sys_write_private(mrb_state *mrb, mrb_value self)
{
  const char *path, *data;
  mrb_int length;
  char temporary[PATH_MAX];
  mrb_get_args(mrb, "zs", &path, &data, &length);
  if (snprintf(temporary, sizeof(temporary), "%s.new", path) >= (int)sizeof(temporary)) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "the path is too long");
  }
  unlink(temporary);
  int fd = open(temporary, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
  if (fd < 0) sys_fail(mrb, temporary);
  bool written = write(fd, data, length) == length;
  if (close(fd) < 0 || !written || rename(temporary, path) < 0) {
    int error = errno;
    unlink(temporary);
    errno = error;
    sys_fail(mrb, path);
  }
  return mrb_nil_value();
}

// Sys.now -> milliseconds of a clock that only goes forward.
static mrb_value
sys_now(mrb_state *mrb, mrb_value self)
{
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return mrb_int_value(mrb, (mrb_int)t.tv_sec * 1000 + t.tv_nsec / 1000000);
}

static mrb_value
sys_uid(mrb_state *mrb, mrb_value self)
{
  return mrb_int_value(mrb, getuid());
}

void
mrb_nunui_gateway_gem_init(mrb_state *mrb)
{
  struct RClass *gateway = mrb_define_module(mrb, "NunuiGateway");
  struct RClass *sys = mrb_define_module_under(mrb, gateway, "Sys");
  mrb_define_module_function(mrb, sys, "open_serial", sys_open_serial, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "flush_input", sys_flush_input, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "spawn", sys_spawn, MRB_ARGS_REQ(2));
  mrb_define_module_function(mrb, sys, "poll", sys_poll, MRB_ARGS_REQ(2));
  mrb_define_module_function(mrb, sys, "read", sys_read, MRB_ARGS_REQ(2));
  mrb_define_module_function(mrb, sys, "write", sys_write, MRB_ARGS_ARG(2, 1));
  mrb_define_module_function(mrb, sys, "close", sys_close, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "exited?", sys_exited, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "kill", sys_kill, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "connect_unix", sys_connect_unix, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "listen_unix", sys_listen_unix, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "accept", sys_accept, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "unlink", sys_unlink, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "entries", sys_entries, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "random_hex", sys_random_hex, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "make_directory", sys_make_directory, MRB_ARGS_REQ(1));
  mrb_define_module_function(mrb, sys, "write_private", sys_write_private, MRB_ARGS_REQ(2));
  mrb_define_module_function(mrb, sys, "now", sys_now, MRB_ARGS_NONE());
  mrb_define_module_function(mrb, sys, "uid", sys_uid, MRB_ARGS_NONE());
  struct RClass *frames = mrb_define_module_under(mrb, gateway, "Frames");
  mrb_define_module_function(mrb, frames, "take", frames_take, MRB_ARGS_REQ(1));
}

void
mrb_nunui_gateway_gem_final(mrb_state *mrb)
{
}

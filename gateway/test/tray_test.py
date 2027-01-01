# Runs nunui-gateway-tray on a D-Bus of its own (dbus-run-session), against
# stand-ins for the tray, nunui-gateway's local socket and its `voice` command.
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest

from gi.repository import Gio, GLib

TRAY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../tray/nunui-gateway-tray")
ITEM = "org.kde.StatusNotifierItem"
WATCHER = "org.kde.StatusNotifierWatcher"
NOTIFICATIONS = "org.freedesktop.Notifications"
XML = f"""
<node>
  <interface name="{WATCHER}">
    <method name="RegisterStatusNotifierItem"><arg type="s" direction="in"/></method>
  </interface>
  <interface name="{NOTIFICATIONS}">
    <method name="Notify">
      <arg type="s" direction="in"/><arg type="u" direction="in"/><arg type="s" direction="in"/>
      <arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="as" direction="in"/>
      <arg type="a{{sv}}" direction="in"/><arg type="i" direction="in"/><arg type="u" direction="out"/>
    </method>
  </interface>
</node>
"""


class TrayTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        self.items = []
        self.notes = []
        self.changes = []
        self.server = None
        self.client = None
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION)
        node = Gio.DBusNodeInfo.new_for_xml(XML)
        for path, interface in [("/StatusNotifierWatcher", WATCHER), ("/org/freedesktop/Notifications", NOTIFICATIONS)]:
            number = self.bus.register_object(path, node.lookup_interface(interface), self.on_call, None, None)
            self.addCleanup(self.bus.unregister_object, number)
        number = self.bus.signal_subscribe(None, ITEM, None, "/StatusNotifierItem", None, Gio.DBusSignalFlags.NONE,
                                           lambda *args: self.changes.append(args[4]))
        self.addCleanup(self.bus.signal_unsubscribe, number)
        self.own(NOTIFICATIONS)
        # As after `rake install_tray`, beside a stand-in for nunui-gateway.
        shutil.copy(TRAY, self.dir)
        self.command = os.path.join(self.dir, "nunui-gateway")
        self.write_command('echo "$@" >> "$0.log"')

    def write_command(self, script):
        with open(self.command, "w") as file:
            file.write(f"#!/bin/sh\n{script}\n")
        os.chmod(self.command, 0o755)

    def own(self, name):
        number = Gio.bus_own_name_on_connection(self.bus, name, Gio.BusNameOwnerFlags.NONE, None, None)
        cleanup = [number]
        self.addCleanup(lambda: cleanup and Gio.bus_unown_name(cleanup.pop()))
        return lambda: Gio.bus_unown_name(cleanup.pop())

    def on_call(self, _bus, sender, _path, _interface, method, parameters, invocation):
        if method == "Notify":
            self.notes.append(parameters.unpack()[4])
            invocation.return_value(GLib.Variant("(u)", (1,)))
        else:
            self.items.append(parameters.unpack()[0])
            self.item = sender
            invocation.return_value(None)

    def wait_for(self, what, seconds=10):
        until = time.monotonic() + seconds
        while not (result := what()):
            self.assertLess(time.monotonic(), until, "it did not come")
            GLib.MainContext.default().iteration(False)
            time.sleep(0.005)
        return result

    def start(self):
        environment = {**os.environ, "XDG_RUNTIME_DIR": self.dir}
        tray = subprocess.Popen([sys.executable, "-B", os.path.join(self.dir, "nunui-gateway-tray")], env=environment)

        def stop():
            tray.kill()
            tray.wait()

        self.addCleanup(stop)

    # The local socket of `nunui-gateway run`.
    def listen(self):
        path = os.path.join(self.dir, "nunui-gateway.sock")
        self.server = socket.socket(socket.AF_UNIX)
        self.server.bind(path)
        self.server.listen()
        self.server.setblocking(False)
        self.addCleanup(self.server.close)

    def accept(self):
        def connected():
            try:
                return self.server.accept()[0]
            except BlockingIOError:
                return None

        self.client = self.wait_for(connected)
        self.client.setblocking(False)
        self.addCleanup(self.client.close)
        self.assertEqual(["subscribe", "status"], [self.request(), self.request()])

    def request(self):
        def line():
            data = b""
            while not data.endswith(b"\n"):
                try:
                    data += self.client.recv(1)
                except BlockingIOError:
                    if not data:
                        return None
            return data

        return json.loads(self.wait_for(line))["cmd"]

    def say(self, *messages):
        for message in messages:
            self.client.sendall(json.dumps(message).encode() + b"\n")

    def call(self, interface, method, parameters):
        answers = []
        self.bus.call(self.item, "/StatusNotifierItem", interface, method, parameters, None, Gio.DBusCallFlags.NONE,
                      5000, None, lambda bus, result: answers.append(bus.call_finish(result)))
        return self.wait_for(lambda: answers)[0].unpack()

    def properties(self):
        return self.call("org.freedesktop.DBus.Properties", "GetAll", GLib.Variant("(s)", (ITEM,)))[0]

    def text(self):
        return self.properties()["ToolTip"][3]

    def click(self):
        self.call(ITEM, "Activate", GLib.Variant("(ii)", (0, 0)))

    def commands(self):
        try:
            with open(f"{self.command}.log") as file:
                return file.read().splitlines()
        except FileNotFoundError:
            return []

    def wait_for_text(self, text):
        self.wait_for(lambda: text in self.text())

    def start_connected(self, state):
        self.listen()
        self.own(WATCHER)
        self.start()
        self.accept()
        self.say({"ok": True}, {"ok": True, "voice": state})
        self.wait_for(lambda: self.items)

    def test_the_icon(self):
        self.start_connected("on")
        self.wait_for_text("鳴らしています")
        self.assertRegex(self.items[0], r"^org\.kde\.StatusNotifierItem-\d+-1$")
        item = self.properties()
        self.assertEqual(["nunui-gateway", "ぬいの声", "Active", False],
                         [item[name] for name in ("Id", "Title", "Status", "ItemIsMenu")])
        width, height, on = item["IconPixmap"][0]
        self.assertEqual(width * height * 4, len(on))
        self.changes.clear()
        self.say({"event": "nunui", "from": "02:00:00:00:00:01", "data": ""}, {"event": "voice", "state": "off"})
        self.wait_for(lambda: self.changes == ["NewIcon", "NewToolTip"])
        self.assertIn("止めています", self.text())
        self.assertNotEqual(on, self.properties()["IconPixmap"][0][2])

    def test_a_click_switches_it(self):
        self.start_connected("on")
        self.wait_for_text("鳴らしています")
        self.click()
        self.wait_for(lambda: self.commands() == ["voice off"])
        # Asked again, for a nunui-gateway that does not tell.
        self.assertEqual("status", self.request())
        self.say({"ok": True, "voice": "off"})
        self.wait_for_text("止めています")
        self.click()
        self.wait_for(lambda: self.commands() == ["voice off", "voice on"])
        self.assertEqual([], self.notes)

    def test_a_click_that_fails_says_why(self):
        self.write_command("echo 'nunui-gateway: no' >&2; exit 1")
        self.start_connected("failed")
        self.wait_for_text("動きません")
        self.click()
        self.wait_for(lambda: self.notes == ["nunui-gateway: no"])

    def test_nothing_to_switch(self):
        self.start_connected("none")
        self.wait_for_text("設定がありません")
        self.click()
        self.wait_for(lambda: self.notes)
        self.assertEqual([], self.commands())

    def test_nunui_gateway_starts_later_and_ends(self):
        self.own(WATCHER)
        self.start()
        self.wait_for(lambda: self.items)
        self.assertIn("動いていません", self.text())
        self.listen()
        self.accept()
        self.say({"ok": True}, {"ok": True, "voice": "on"})
        self.wait_for_text("鳴らしています")
        self.client.close()
        self.wait_for_text("動いていません")
        self.accept()

    def test_the_tray_starts_later_and_again(self):
        self.start()
        time.sleep(0.5)
        leave = self.own(WATCHER)
        self.wait_for(lambda: len(self.items) == 1)
        leave()
        time.sleep(0.2)
        self.own(WATCHER)
        self.wait_for(lambda: len(self.items) == 2)


if __name__ == "__main__":
    unittest.main()

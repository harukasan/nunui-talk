# Checks ESPNow on the device: for 60s, broadcasts a number every 2s, sends one
# to the peer if there is one, and prints whatever comes with its strength.
# Run it on two boards at the same access point, or have the other device
# answer (docs/espnow.md). "longest send" is how long a send held its task.
# Usage: stop the app with Ctrl-C on the serial console, then in irb:
#   $espnow_peer = ["aa:bb:cc:dd:ee:ff", "<32 hex digits>"]  # or without the key; leave out for broadcast only
#   load "/home/bringup/espnow.mrb"
require "machine"

puts "espnow: this is #{ESPNow.mac}"
if ESPNow.active?
  puts "espnow: on channel #{ESPNow.channel}"
  peer = nil
  if $espnow_peer
    mac, key = $espnow_peer
    peer = key ? ESPNow.add_peer(mac, key: key) : ESPNow.add_peer(mac)
  end
  started = Machine.board_millis
  sent_at = nil
  count = 0
  arrived = 0
  heard = 0
  longest = 0
  while Machine.board_millis - started < 60_000
    if sent_at.nil? || Machine.board_millis - sent_at >= 2000
      sent_at = Machine.board_millis
      count += 1
      puts "espnow: could not broadcast" unless ESPNow.send(ESPNow::BROADCAST, "bringup #{count}")
      if peer
        before = Machine.board_millis
        ok = peer.send("bringup #{count} to you")
        took = Machine.board_millis - before
        longest = took if took > longest
        arrived += 1 if ok
        puts "espnow: #{count} to #{peer.mac}: #{ok ? 'arrived' : 'lost'} in #{took}ms"
      end
    end
    message = ESPNow.recv
    if message
      heard += 1
      puts "espnow: from #{message[0]} (#{message[3]}dBm#{message[2] ? ', secure' : ''}): #{message[1].inspect}"
    else
      sleep_ms(20)
    end
  end
  puts "espnow: sent #{count}, #{arrived} arrived at the peer, heard #{heard}, longest send #{longest}ms"
  puts "espnow: dropped #{ESPNow.dropped}, wrong HMAC #{ESPNow.rejected}, table #{ESPNow.peers_table.inspect}"
  ESPNow.close
else
  puts "espnow: no Wi-Fi"
end

require "socket"

# Builds the SSLContext from /etc/nui.json, or returns nil for plain HTTP.
# The context is reused for every connection so that the certificates are parsed once.
module TLS
  # What SSLSocket.open says when the peer cut the connection (the patch
  # vendor/patches/picoruby/0002-ssl-timeout-and-reason.patch gives the reason).
  RESET = "handshake: reset by the peer"

  # SSLSocket.open, which connects and does the handshake, tried once more if
  # the peer cut it. Use it in place of SSLSocket.open.
  #
  # The server's side now and then cuts a new connection right after the
  # ClientHello, and answers the next one (12 of 42 on a nui, measured
  # 2026-12-26; from a PC too, more often when the ClientHello goes out 12ms
  # after the connection, as the nui's does, than at once). Other failures, such
  # as a certificate that does not verify or a timeout, would only fail again.
  def self.open(host, port, context)
    SSLSocket.open(host, port, context)
  rescue => e
    raise unless e.message.include?(RESET)
    puts "nui: #{e.message}, connecting again"
    SSLSocket.open(host, port, context)
  end

  def self.context(config)
    return nil unless config["tls"]
    ctx = SSLContext.new
    ctx.ca_file = config["ca_file"] || "/etc/ca.pem"
    if config["cert_file"]
      # The client certificate for mTLS, issued by Cloudflare for this device.
      ctx.cert_file = config["cert_file"]
      ctx.key_file = config["key_file"]
    end
    ctx.verify_mode = SSLContext::VERIFY_PEER
    ctx
  end
end

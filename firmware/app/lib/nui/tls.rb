require "socket"

# Builds the SSLContext from /etc/nui.json, or returns nil for plain HTTP.
# The context is reused for every connection so that the certificates are parsed once.
module TLS
  # The server's side now and then cuts a new connection right after the
  # ClientHello, and answers the next one (12 of 42 on a nui, 23 of 600 from a
  # PC, measured 2026-12-26). A failure within this time is tried again.
  # Later ones are not: a certificate that does not verify takes a whole
  # handshake (1s or more), and a server that says nothing the 10s of the
  # socket's limit.
  RETRY_WITHIN_MS = 1000

  # SSLSocket.open, which connects and does the handshake, tried once more if
  # it failed at once. Use it in place of SSLSocket.open.
  def self.open(host, port, context)
    started = Machine.board_millis
    begin
      SSLSocket.open(host, port, context)
    rescue => e
      raise if Machine.board_millis - started > RETRY_WITHIN_MS
      puts "nui: #{e.message}, connecting again"
      SSLSocket.open(host, port, context)
    end
  end

  def self.context(config)
    return nil unless config["tls"]
    ctx = SSLContext.new
    ctx.ca_file = config["ca_file"] || "/etc/ca.pem"
    if config["cert_file"]
      # The client certificate for mTLS, issued by Cloudflare for this device.
      ctx.cert_file = config["cert_file"]
      if config["ds_key_file"]
        # Its key is in the Digital Signature peripheral, where nothing can
        # read it. The file is the key encrypted for the peripheral of this
        # device (tools/make-ds-key.py), which is of no use anywhere else.
        data = File.open(config["ds_key_file"], "r") { |f| f.read }
        DSKey.set(ctx, data, config["ds_key_block"] || 0)
        # Signs once, which raises now when the file is not for the key in
        # this device's eFuse block, and not only in the first handshake.
        DSKey.sign_ms
      else
        ctx.key_file = config["key_file"]
      end
    end
    ctx.verify_mode = SSLContext::VERIFY_PEER
    ctx
  end
end

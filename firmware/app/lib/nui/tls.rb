require "socket"

# Builds the SSLContext from /etc/nui.json, or returns nil for plain HTTP.
# The context is reused for every connection so that the certificates are parsed once.
module TLS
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

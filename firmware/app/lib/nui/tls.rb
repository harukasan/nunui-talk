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
      ctx.key_file = config["key_file"]
    end
    ctx.verify_mode = SSLContext::VERIFY_PEER
    ctx
  end
end

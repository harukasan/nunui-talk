require_relative "test_helper"

$LOADED_FEATURES << "socket.rb"

# Records what TLS.context sets.
class SSLContext
  VERIFY_PEER = 1
  attr_accessor :ca_file, :cert_file, :key_file, :verify_mode
end

module DSKey
  class << self
    attr_accessor :calls, :signed, :broken
  end

  def self.set(context, data, key_block)
    DSKey.calls << [context, data, key_block]
  end

  # Raises as the device does when the data and the eFuse key do not match.
  def self.sign_ms
    raise "DSKey.sign_ms: the DS peripheral could not sign" if DSKey.broken
    DSKey.signed += 1
    300
  end
end

require "nui/tls"
require "tempfile"

class TLSTest < Minitest::Test
  def setup
    DSKey.calls = []
    DSKey.signed = 0
    DSKey.broken = false
  end

  def test_no_context_without_tls
    assert_nil TLS.context({ "tls" => false })
  end

  def test_the_key_from_a_file
    ctx = TLS.context({ "tls" => true, "cert_file" => "/etc/client.crt", "key_file" => "/etc/client.key" })
    assert_equal "/etc/ca.pem", ctx.ca_file
    assert_equal "/etc/client.crt", ctx.cert_file
    assert_equal "/etc/client.key", ctx.key_file
    assert_equal SSLContext::VERIFY_PEER, ctx.verify_mode
    assert_empty DSKey.calls
  end

  def test_the_key_in_the_ds_peripheral
    Tempfile.create("client.ds") do |file|
      file.binmode
      file.write("\x5F\x00\x00\x00data".b)
      file.close
      ctx = TLS.context({ "tls" => true, "cert_file" => "/etc/client.crt", "ds_key_file" => file.path, "ds_key_block" => 2 })
      assert_equal "/etc/client.crt", ctx.cert_file
      assert_nil ctx.key_file
      assert_equal [[ctx, "\x5F\x00\x00\x00data".b, 2]], DSKey.calls.map { |c, data, block| [c, data.b, block] }
    end
  end

  def test_the_ds_key_signs_once_to_check_it
    Tempfile.create("client.ds") do |file|
      file.close
      config = { "tls" => true, "cert_file" => "/etc/client.crt", "ds_key_file" => file.path }
      TLS.context(config)
      assert_equal 1, DSKey.signed
      DSKey.broken = true
      assert_raises(RuntimeError) { TLS.context(config) }
    end
  end

  def test_the_ds_key_block_is_0_by_default
    Tempfile.create("client.ds") do |file|
      file.close
      TLS.context({ "tls" => true, "cert_file" => "/etc/client.crt", "ds_key_file" => file.path })
      assert_equal 0, DSKey.calls[0][2]
    end
  end
end

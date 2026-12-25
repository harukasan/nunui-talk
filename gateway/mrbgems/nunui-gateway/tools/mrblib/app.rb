status = begin
  NunuiGateway.main(ARGV)
rescue Interrupt
  130
rescue => e
  NunuiGateway.log("#{e.message} (#{e.class})")
  1
end
Machine.exit(status.is_a?(Integer) ? status : 0)

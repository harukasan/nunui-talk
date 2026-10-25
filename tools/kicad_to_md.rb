#!/usr/bin/env ruby
# frozen_string_literal: true

# KiCad の回路図から部品表・ネット一覧・ピン表を Markdown に書き出す。
#
#   ruby tools/kicad_to_md.rb ~/KiCad/nunui-board docs/hardware/nunui-board.md
#
# 出力先のファイルがあれば GENERATED_BEGIN〜GENERATED_END の間だけを差し替える。
# 囲みの外に手で書いた補足は残る。

require "tmpdir"
require "open3"

GENERATED_BEGIN = "<!-- generated: tools/kicad_to_md.rb -->"
GENERATED_END = "<!-- /generated -->"

# ピン表を出す部品の参照記号の頭文字
PIN_TABLE_PREFIXES = %w[U J MK].freeze

def tokenize(text)
  text.scan(/"(?:[^"\\]|\\.)*"|[()]|[^\s()"]+/)
end

def parse(tokens)
  stack = [[]]
  tokens.each do |tok|
    case tok
    when "(" then stack.push([])
    when ")"
      node = stack.pop
      stack.last << node
    else
      stack.last << (tok.start_with?('"') ? tok[1..-2].gsub('\\"', '"') : tok)
    end
  end
  stack.first.first
end

def children(node, key)
  node.select { |c| c.is_a?(Array) && c.first == key }
end

def value(node, key)
  child = children(node, key).first
  child && child.size > 1 && child[1].is_a?(String) ? child[1] : ""
end

def export_netlist(sch)
  Dir.mktmpdir do |dir|
    out = File.join(dir, "netlist.net")
    _, err, status = Open3.capture3("kicad-cli", "sch", "export", "netlist",
                                    "--format", "kicadsexpr", "-o", out, sch)
    abort "kicad-cli failed: #{err}" unless status.success?
    File.read(out)
  end
end

def md_escape(text)
  text.to_s.gsub("|", "\\|")
end

def net_label(name)
  "`#{name.delete_prefix('/')}`"
end

def natural_key(ref)
  ref.scan(/\d+|\D+/).map { |s| s.match?(/\A\d+\z/) ? s.to_i : s }
end

def load_design(project_dir)
  name = File.basename(File.expand_path(project_dir))
  sch = File.join(project_dir, "#{name}.kicad_sch")
  abort "not found: #{sch}" unless File.exist?(sch)

  root = parse(tokenize(export_netlist(sch)))
  design = children(root, "design").first
  comps = children(children(root, "components").first, "comp").map do |c|
    { ref: value(c, "ref"), value: value(c, "value"),
      footprint: value(c, "footprint"), description: value(c, "description") }
  end
  nets = children(children(root, "nets").first, "net").map do |n|
    nodes = children(n, "node").map do |x|
      { ref: value(x, "ref"), pin: value(x, "pin"), func: value(x, "pinfunction") }
    end
    { name: value(n, "name"), nodes: nodes }
  end

  { name: name, sch: sch, tool: value(design, "tool"), date: value(design, "date")[0, 10],
    comps: comps.sort_by { |c| natural_key(c[:ref]) }, nets: nets }
end

# 未接続ピンのネットは KiCad が "unconnected-(...)" と名付ける
def unconnected?(net)
  net[:name].start_with?("unconnected-")
end

def pin_name(node)
  # pinfunction は "G9_14" のように "名前_番号" になっているので番号を落とす
  func = node[:func].sub(/_#{Regexp.escape(node[:pin])}\z/, "")
  func.empty? ? "" : func
end

def render(design)
  pin_index = Hash.new { |h, k| h[k] = {} }
  design[:nets].each do |net|
    net[:nodes].each do |node|
      pin_index[node[:ref]][node[:pin]] = { net: net, name: pin_name(node) }
    end
  end

  out = []
  out << GENERATED_BEGIN
  out << ""
  out << "出典: `#{design[:sch].sub(Dir.home, '~')}` (#{design[:tool]}、#{design[:date]} に書き出し)"
  out << ""
  out << "### 部品表"
  out << ""
  out << "| 参照記号 | 値 | フットプリント | 説明 |"
  out << "|---|---|---|---|"
  design[:comps].each do |c|
    out << "| #{c[:ref]} | #{md_escape(c[:value])} | `#{c[:footprint]}` | #{md_escape(c[:description])} |"
  end
  out << ""
  out << "部品数: #{design[:comps].size}"
  out << ""

  out << "### ネット一覧"
  out << ""
  out << "| ネット | 接続 (参照記号.ピン 名前) |"
  out << "|---|---|"
  design[:nets].reject { |n| unconnected?(n) }.each do |net|
    nodes = net[:nodes].sort_by { |x| natural_key("#{x[:ref]}.#{x[:pin]}") }.map do |x|
      name = pin_name(x)
      name.empty? ? "#{x[:ref]}.#{x[:pin]}" : "#{x[:ref]}.#{x[:pin]} #{md_escape(name)}"
    end
    out << "| #{net_label(net[:name])} | #{nodes.join(', ')} |"
  end
  out << ""

  open_pins = design[:nets].select { |n| unconnected?(n) }.flat_map { |n| n[:nodes] }
  out << "### 未接続ピン"
  out << ""
  if open_pins.empty?
    out << "なし"
  else
    out << "| 参照記号.ピン | 名前 |"
    out << "|---|---|"
    open_pins.sort_by { |x| natural_key("#{x[:ref]}.#{x[:pin]}") }.each do |x|
      out << "| #{x[:ref]}.#{x[:pin]} | #{md_escape(pin_name(x))} |"
    end
  end
  out << ""

  design[:comps].select { |c| PIN_TABLE_PREFIXES.any? { |p| c[:ref].match?(/\A#{p}\d/) } }.each do |c|
    pins = pin_index[c[:ref]]
    next if pins.empty?

    out << "### #{c[:ref]} (#{md_escape(c[:value])}) のピン"
    out << ""
    out << "| ピン | 名前 | ネット |"
    out << "|---|---|---|"
    pins.keys.sort_by { |p| natural_key(p) }.each do |pin|
      entry = pins[pin]
      net = unconnected?(entry[:net]) ? "(未接続)" : net_label(entry[:net][:name])
      out << "| #{pin} | #{md_escape(entry[:name])} | #{net} |"
    end
    out << ""
  end

  out << GENERATED_END
  out.join("\n")
end

def write_output(path, design, body)
  if File.exist?(path)
    text = File.read(path)
    pattern = /#{Regexp.escape(GENERATED_BEGIN)}.*?#{Regexp.escape(GENERATED_END)}/m
    abort "#{path}: generated markers not found" unless text.match?(pattern)
    File.write(path, text.sub(pattern) { body })
  else
    File.write(path, "# #{design[:name]}\n\n#{body}\n")
  end
end

if ARGV.size != 2
  warn "usage: #{$PROGRAM_NAME} KICAD_PROJECT_DIR OUTPUT.md"
  exit 1
end

design = load_design(ARGV[0])
write_output(ARGV[1], design, render(design))

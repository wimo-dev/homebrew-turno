class TurnoBrowser < Formula
  desc "Browser identities and MCP server for signed-in sessions"
  homepage "https://turno.wimo.dev"
  url "https://registry.npmjs.org/turno-browser/-/turno-browser-0.27.1.tgz"
  sha256 "20a0deaf3b61e53310eb88026ea4b10525dc03d333623fff4d895080b6f2090e"
  license "Apache-2.0"

  livecheck do
    url "https://registry.npmjs.org/turno-browser/latest"
    regex(/"version":\s*"(\d+(?:\.\d+)+)"/i)
  end

  depends_on "node"

  def install
    # The shipped shrinkwrap omits build dependencies, which npm checks even with --omit=dev.
    manifest = JSON.parse(File.read("package.json"))
    manifest.delete("devDependencies")
    File.write("package.json", JSON.pretty_generate(manifest))

    package = libexec/"lib/node_modules/turno-browser"
    package.install Dir["*"]
    cd package do
      system "npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund",
             "--cache=#{HOMEBREW_CACHE}/npm_cache"
    end
    chmod 0755, package/"dist/cli/main.js"
    chmod 0755, package/"dist/bin/mcp.js"
    bin.install_symlink package/"dist/cli/main.js" => "turno-browser"
    bin.install_symlink package/"dist/bin/mcp.js" => "turno-browser-mcp"
  end

  def caveats
    <<~EOS
      Use an installed Chromium-based browser or run:
        turno-browser install-browser
      Set up an identity with:
        turno-browser init
      Upgrade with:
        brew upgrade turno-browser
    EOS
  end

  test do
    assert_match "turno-browser #{version}", shell_output("#{bin}/turno-browser --version")
    assert_equal [], JSON.parse(shell_output("#{bin}/turno-browser list --json"))
    mcp_help = shell_output("#{bin}/turno-browser-mcp --help")
    assert_match "turno-browser-mcp --identity", mcp_help
    assert_match "Usage: Playwright MCP", mcp_help
    cd libexec/"lib/node_modules/turno-browser" do
      system "npm", "ls", "--omit=dev", "--all"
    end
  end
end

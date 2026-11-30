#!/bin/bash
# Startup script for School Proxy Suite

set -e

echo "🚀 Starting School Proxy Suite..."

# Check if node_modules exists
if [ ! -d "node_modules" ]; then
    echo "📦 Installing dependencies..."
    npm ci
fi

# Check for .env file
if [ ! -f ".env" ]; then
    echo "⚙️  Creating .env from example..."
    cp .env.example .env
fi

# Start the server
echo "🌐 Server starting on http://localhost:${PORT:-3000}"
echo "   Press Ctrl+C to stop"
echo ""

exec node server.js
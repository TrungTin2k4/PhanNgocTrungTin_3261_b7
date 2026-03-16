const mongoose = require('mongoose')

const replSetName = process.argv[2] || 'rs0'
const host = process.argv[3] || '127.0.0.1:27017'
const uri = 'mongodb://127.0.0.1:27017/admin?directConnection=true'

function sleep(ms) {
    return new Promise(function (resolve) {
        setTimeout(resolve, ms)
    })
}

async function withAdminConnection(work) {
    const connection = await mongoose.createConnection(uri).asPromise()

    try {
        return await work(connection.db.admin())
    } finally {
        await connection.close()
    }
}

async function ensureReplicaSetInitialized() {
    const config = {
        _id: replSetName,
        members: [
            {
                _id: 0,
                host: host
            }
        ]
    }

    try {
        await withAdminConnection(function (admin) {
            return admin.command({
                replSetInitiate: config
            })
        })
        console.log('Replica set initialized')
    } catch (error) {
        const message = error && error.message ? error.message : String(error)
        if (message.includes('already initialized')) {
            console.log('Replica set already initialized')
            return
        }
        throw error
    }
}

async function waitForPrimary(maxAttempts) {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
            const hello = await withAdminConnection(function (admin) {
                return admin.command({ hello: 1 })
            })

            if (hello.isWritablePrimary || hello.ismaster) {
                return hello
            }
        } catch (error) {
        }

        await sleep(1000)
    }

    throw new Error('MongoDB did not become PRIMARY in time')
}

async function getReplicaSetStatus() {
    return await withAdminConnection(function (admin) {
        return admin.command({ replSetGetStatus: 1 })
    })
}

async function main() {
    await ensureReplicaSetInitialized()
    const hello = await waitForPrimary(30)
    const status = await getReplicaSetStatus()

    console.log(JSON.stringify({
        setName: hello.setName,
        primary: hello.primary || host,
        members: status.members.map(function (member) {
            return {
                name: member.name,
                stateStr: member.stateStr
            }
        })
    }, null, 2))
}

main().catch(function (error) {
    console.error(error.message)
    process.exit(1)
})
